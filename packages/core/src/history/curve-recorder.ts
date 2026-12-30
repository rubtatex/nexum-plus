import type { AttributeValue } from '@nexumplus/sdk';
import type { CompleteDescriptor } from '../devices/descriptor.ts';
import type { Device, ReadingSource } from '../devices/device.ts';
import type { Clock, Jump } from './clock.ts';
import { FINE_MS, type Point, type SeriesId, type SeriesInfo, type SeriesPoints, type SeriesRange } from './model.ts';
import { floorTo, tidyNumber } from './resample.ts';

/** Waiting for a file that does not take them: some hours of a few curves. */
const MAX_WAITING = 20_000;

/** One curve being drawn. */
interface Curve {
  info: SeriesInfo;
  /** Null: nobody knows it. */
  value: number | null;
  /** When what is counted in the bucket stops. */
  countedUntil: number;
  bucket: number;
  lowest: number;
  highest: number;
  total: number;
  weight: number;
  /** The last that was known. */
  known: number;
  /** Whether it changed in the bucket. Otherwise there is nothing to say of it. */
  isChanged: boolean;
  waiting: Point[];
  leaving: Point[];
  isInterrupted: boolean;
}

/** The curves of one description of a device, by source and key. Null for what has none. */
interface DeviceCurves {
  descriptor: CompleteDescriptor;
  curves: Map<string, Curve | null>;
}

/**
 * Follows values in memory, and keeps of each what it was during each bucket of time in which it changed. A value that
 * stays costs nothing, however often it is sent.
 */
export class CurveRecorder {
  readonly #clock: Clock;
  readonly #onWaiting: () => void;
  readonly #curves = new Map<string, Curve>();
  readonly #byDevice = new WeakMap<Device, DeviceCurves>();
  /** Those with something to say of the present bucket, or that wait to be written. */
  readonly #active = new Set<Curve>();
  #waiting = 0;

  constructor(clock: Clock, onWaiting: () => void) {
    this.#clock = clock;
    this.#onWaiting = onWaiting;
  }

  get hasActive(): boolean {
    return this.#active.size > 0;
  }

  /** How many points could be written. */
  get waiting(): number {
    return this.#waiting;
  }

  note(device: Device, source: ReadingSource, key: string, given: AttributeValue): void {
    const curve = this.#find(device, source, key);
    if (!curve) return;
    const value = typeof given === 'boolean' ? Number(given) : typeof given === 'number' && Number.isFinite(given) ? given : null;
    if (value === curve.value) return;
    this.#advance(curve, this.#clock.now());
    // The clock may have jumped just now, which ended the curve and began it again.
    if (value !== null) {
      curve.lowest = Math.min(curve.lowest, value);
      curve.highest = Math.max(curve.highest, value);
      curve.known = value;
    }
    curve.value = value;
    this.#mark(curve);
  }

  /** What is to be written now. `finish` says how it went. `isEnd` includes the present bucket. */
  takeWaiting(isEnd = false): SeriesPoints[] {
    const now = this.#clock.now();
    const taken: SeriesPoints[] = [];
    for (const curve of this.#active) {
      this.#advance(curve, now);
      if (isEnd && curve.isChanged) this.#close(curve);
      if (curve.waiting.length > 0) {
        taken.push({ series: curve.info, points: curve.waiting, isInterrupted: curve.isInterrupted });
        curve.leaving = curve.waiting;
        curve.waiting = [];
      }
      if (!curve.isChanged) this.#active.delete(curve);
    }
    this.#waiting = 0;
    return taken;
  }

  finish(isWritten: boolean): void {
    for (const curve of this.#curves.values()) {
      if (curve.leaving.length === 0) continue;
      if (isWritten) curve.isInterrupted = false;
      else {
        curve.waiting = [...curve.leaving, ...curve.waiting];
        this.#waiting += curve.leaving.length;
        this.#active.add(curve);
      }
      curve.leaving = [];
    }
    if (this.#waiting > MAX_WAITING) this.#loseWaiting();
  }

  /** What is not in the file, the present bucket included. */
  listUnwritten(id: SeriesId): Point[] {
    const curve = this.#curves.get(nameOf(id));
    if (!curve) return [];
    this.#advance(curve, this.#clock.now());
    return [...curve.leaving, ...curve.waiting, ...(curve.isChanged ? [toPoint(curve)] : [])];
  }

  listDevices(): string[] {
    return [...new Set([...this.#curves.values()].map(({ info }) => info.device))];
  }

  /** The curves with something that is not in the file. */
  listSeries(device?: string): SeriesRange[] {
    return [...this.#curves.values()].flatMap(({ info }) => {
      if (device !== undefined && info.device !== device) return [];
      const points = this.listUnwritten(info);
      return points.length === 0 ? [] : [{ ...info, firstAt: points[0]!.at, lastAt: points.at(-1)!.at }];
    });
  }

  /** Nothing is known of any value any more, until it is noted again. */
  endAll(): void {
    const now = this.#clock.now();
    for (const curve of this.#curves.values()) {
      if (curve.value === null) continue;
      this.#advance(curve, now);
      curve.value = null;
      this.#mark(curve);
    }
  }

  /** Forgets points before a time. A value that is still known goes on from there. */
  forget(before: number, device?: string): void {
    const now = this.#clock.now();
    for (const curve of this.#curves.values()) {
      if (device !== undefined && curve.info.device !== device) continue;
      this.#advance(curve, now);
      curve.waiting = curve.waiting.filter(({ at }) => at >= before);
      curve.leaving = [];
      curve.isInterrupted = false;
      if (curve.bucket < before) this.#begin(curve, now);
    }
    this.#count();
  }

  /** For a device that is gone for good. */
  drop(device: string): void {
    for (const [name, curve] of this.#curves) {
      if (curve.info.device !== device) continue;
      this.#curves.delete(name);
      this.#active.delete(curve);
    }
    this.#count();
  }

  jump({ byMs, isCorrection }: Jump, now: number): void {
    const shift = floorTo(byMs, FINE_MS);
    for (const curve of this.#curves.values()) {
      if (isCorrection) {
        for (const point of curve.waiting) point.at += shift;
        curve.bucket += shift;
        curve.countedUntil += shift;
        continue;
      }
      // What was drawn ends at the time it was, and goes on at the time it is.
      this.#advance(curve, now - byMs);
      const { value } = curve;
      if (value === null) {
        this.#close(curve);
        this.#begin(curve, now);
        continue;
      }
      curve.value = null;
      curve.isChanged = true;
      this.#close(curve);
      curve.value = value;
      this.#begin(curve, now);
    }
  }

  // ---

  #find(device: Device, source: ReadingSource, key: string): Curve | null {
    const { descriptor } = device;
    let known = this.#byDevice.get(device);
    if (known?.descriptor !== descriptor) this.#byDevice.set(device, (known = { descriptor, curves: new Map() }));
    const name = `${source} ${key}`;
    let curve = known.curves.get(name);
    if (curve === undefined || (curve && this.#curves.get(nameOf(curve.info)) !== curve)) {
      known.curves.set(name, (curve = this.#open(device.id, descriptor, source, key)));
    }
    return curve;
  }

  #open(device: string, descriptor: CompleteDescriptor, source: ReadingSource, key: string): Curve | null {
    const info = describe(device, descriptor, source, key);
    if (!info) return null;
    const known = this.#curves.get(nameOf(info));
    if (known) {
      known.info = info;
      return known;
    }
    const curve: Curve = { info, value: null, countedUntil: 0, bucket: 0, lowest: 0, highest: 0, total: 0, weight: 0, known: 0, isChanged: false, waiting: [], leaving: [], isInterrupted: false };
    clear(curve, this.#clock.now());
    this.#curves.set(nameOf(info), curve);
    return curve;
  }

  /** Counts the present value for the time that passed. */
  #advance(curve: Curve, now: number): void {
    const end = curve.bucket + FINE_MS;
    count(curve, Math.min(now, end));
    if (now < end) return;
    this.#close(curve);
    clear(curve, now);
  }

  #close(curve: Curve): void {
    if (!curve.isChanged) return;
    curve.isChanged = false;
    curve.waiting.push(toPoint(curve));
    this.#waiting += 1;
    this.#active.add(curve);
  }

  /** A curve that says what it is at the moment, whatever was said before. */
  #begin(curve: Curve, now: number): void {
    clear(curve, now);
    curve.isChanged = false;
    if (curve.value === null) return;
    curve.total = 0;
    curve.weight = 0;
    this.#mark(curve);
  }

  #mark(curve: Curve): void {
    curve.isChanged = true;
    this.#active.add(curve);
    this.#onWaiting();
  }

  #loseWaiting(): void {
    for (const curve of this.#active) {
      if (curve.waiting.length === 0) continue;
      curve.waiting = [];
      curve.isInterrupted = true;
    }
    this.#waiting = 0;
  }

  #count(): void {
    this.#waiting = 0;
    for (const curve of this.#active) this.#waiting += curve.waiting.length;
  }
}

const nameOf = ({ device, source, key }: SeriesId): string => `${device} ${source} ${key}`;

function count(curve: Curve, until: number): void {
  const durationMs = until - curve.countedUntil;
  if (durationMs <= 0) return;
  curve.countedUntil = until;
  if (curve.value === null) return;
  curve.total += curve.value * durationMs;
  curve.weight += durationMs;
}

/** Starts the bucket of that time, in which the value was so far what it is. */
function clear(curve: Curve, now: number): void {
  const { value } = curve;
  curve.bucket = floorTo(now, FINE_MS);
  curve.countedUntil = curve.bucket;
  curve.total = 0;
  curve.weight = 0;
  curve.lowest = value ?? Infinity;
  curve.highest = value ?? -Infinity;
  curve.known = value ?? curve.known;
  count(curve, now);
}

const toPoint = ({ bucket, lowest, highest, total, weight, known, value }: Curve): Point => ({
  at: bucket,
  lowest,
  highest,
  mean: weight > 0 ? tidyNumber(total / weight) : known,
  last: value,
});

/** Undefined for what is not drawn: texts, choices, what happens once. */
function describe(device: string, { attributes, capabilities }: CompleteDescriptor, source: ReadingSource, key: string): SeriesInfo | undefined {
  const found = (source === 'attribute' ? attributes : capabilities).find((item) => item.key === key);
  if (!found || !(found.kind === 'number' || found.kind === 'level' || found.kind === 'position' || (found.kind === 'toggle' && source === 'capability'))) return undefined;
  const { unit = null, min = null, max = null } = found.kind === 'toggle' ? { min: 0, max: 1 } : found;
  return { device, source, key, name: found.name, kind: found.kind, unit, min, max };
}
