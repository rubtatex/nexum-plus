import type { Capability, FramePoint, LevelCapability, PositionCapability } from '@nexumplus/sdk';
import { ApiError } from '../api/errors.ts';
import { requireValue, restOf, riseTowards, snap, type NumericCapability } from './values.ts';

const MIN_DURATION_MS = 20;
const MAX_DURATION_MS = 86_400_000;
/** Between two values sent to hardware that is not fed frames. */
const COMMAND_STEP_MS = 100;
/** A timer is never exactly on time: only beyond that does a move start from the present moment. */
const LATENESS_MS = 50;

export interface PatternPoint {
  /** From the beginning. */
  atMs: number;
  value: number;
  /** By capability key. */
  with?: Record<string, number>;
}

/** Values over time, as sent by a client. */
export interface Pattern {
  points: PatternPoint[];
  /** The time of the last point by default. */
  durationMs?: number;
  loop?: boolean;
  /** `linear` by default. */
  interpolation?: 'linear' | 'step';
}

export type PlayableCapability = LevelCapability | PositionCapability;

export function requirePlayable(capability: Capability): PlayableCapability {
  if (capability.kind === 'level' || capability.kind === 'position') return capability;
  throw new ApiError(400, 'not_playable', `"${capability.key}" is a ${capability.kind}: it cannot follow a pattern`);
}

/** Checks a pattern whose shape is right against the device, and completes it. */
export function requirePattern(
  capability: PlayableCapability,
  pattern: Pattern,
  find: (key: string) => Capability | undefined,
): Required<Pattern> {
  const { points, loop = false, interpolation = 'linear' } = pattern;
  const lastAt = points.at(-1)?.atMs ?? 0;
  const durationMs = pattern.durationMs ?? lastAt;
  if (points.some(({ atMs }, index) => index > 0 && atMs <= points[index - 1]!.atMs)) {
    throw invalid('The points must be in the order of their times, each at a different one');
  }
  if (durationMs < Math.max(lastAt, MIN_DURATION_MS) || durationMs > MAX_DURATION_MS) {
    throw invalid(`A pattern lasts at least ${MIN_DURATION_MS} ms, at most a day, and no less than its points`);
  }
  if (capability.kind === 'position' && interpolation === 'step') {
    throw invalid(`"${capability.key}" moves from point to point: it cannot jump`);
  }

  const companions = Object.keys(points[0]?.with ?? {}).map((key) => {
    const companion = capability.pattern?.with?.includes(key) ? find(key) : undefined;
    if (!companion) throw invalid(`"${key}" does not change along with "${capability.key}"`);
    return companion;
  });
  for (const point of points) {
    requireValue(capability, point.value);
    const values = point.with ?? {};
    if (Object.keys(values).length !== companions.length) throw invalid('Every point must have the same values');
    for (const companion of companions) requireValue(companion, values[companion.key] ?? null);
  }
  return { points, durationMs, loop, interpolation };
}

function invalid(message: string): ApiError {
  return new ApiError(400, 'invalid_pattern', message);
}

/** What applies to a value at the moment it is sent. */
export interface ValueRules {
  limit: (value: number) => number;
  maxRise: () => number | undefined;
  /** What the device has, when known. */
  current: () => number | undefined;
}

export interface PlayerOptions {
  capability: PlayableCapability;
  pattern: Required<Pattern>;
  minIntervalMs: number;
  rules: ValueRules;
  companions: { capability: NumericCapability; rules: ValueRules }[];
}

export interface Frame {
  points: FramePoint[];
  /** When the following one is due, from the beginning. */
  nextAtMs: number;
}

/**
 * Turns a pattern into what the device takes, given the time elapsed. Keeps no clock of its own, so that
 * a late frame never delays those that follow.
 */
export class PatternPlayer {
  readonly frameMs: number;
  readonly #options: PlayerOptions;
  readonly #stepMs: number;
  readonly #pointsPerFrame: number;
  readonly #rises = new Map<string, number>();

  constructor(options: PlayerOptions) {
    const { capability, minIntervalMs } = options;
    this.#options = options;
    this.#stepMs =
      capability.kind === 'position'
        ? Math.max(capability.pattern?.stepMs ?? minIntervalMs, capability.duration.min, 1)
        : (capability.pattern?.stepMs ?? Math.max(minIntervalMs, COMMAND_STEP_MS));
    this.#pointsPerFrame = capability.pattern?.pointsPerFrame ?? 1;
    this.frameMs = this.#stepMs * this.#pointsPerFrame;
  }

  get isLoop(): boolean {
    return this.#options.pattern.loop;
  }

  /** The value to hold once a level is over. */
  get lastValue(): number {
    return this.limit(snap(this.#options.capability, this.#options.pattern.points.at(-1)!.value));
  }

  /** Lowers a value to the ceilings of the moment, those of whoever started the pattern included. */
  limit(value: number): number {
    return this.#options.rules.limit(value);
  }

  /** `dueMs` is when the frame was expected. Undefined once the pattern is over. */
  frameAt(elapsedMs: number, dueMs: number): Frame | undefined {
    return this.#options.capability.kind === 'position'
      ? this.#movesAt(elapsedMs - dueMs > LATENESS_MS ? elapsedMs : dueMs)
      : this.#stepsAt(dueMs + Math.floor(Math.max(0, elapsedMs - dueMs) / this.frameMs) * this.frameMs);
  }

  #stepsAt(fromMs: number): Frame | undefined {
    const { durationMs, loop } = this.#options.pattern;
    if (!loop && fromMs >= durationMs) return undefined;
    const points: FramePoint[] = [];
    for (let index = 0; index < this.#pointsPerFrame; index += 1) {
      const atMs = fromMs + index * this.#stepMs;
      points.push(this.#toFramePoint((read) => this.#sample(loop ? atMs % durationMs : atMs, read), this.#stepMs));
    }
    return { points, nextAtMs: fromMs + this.frameMs };
  }

  #movesAt(fromMs: number): Frame | undefined {
    const { capability } = this.#options;
    const longestMs = capability.kind === 'position' ? capability.duration.max : Infinity;
    const points: FramePoint[] = [];
    let atMs = fromMs;
    while (points.length < this.#pointsPerFrame) {
      const target = this.#findTarget(atMs);
      if (!target) break;
      const durationMs = Math.round(Math.min(target.atMs - atMs, longestMs));
      points.push(this.#toFramePoint((read) => read(target.point), durationMs));
      atMs = target.atMs;
    }
    return points.length > 0 ? { points, nextAtMs: atMs } : undefined;
  }

  /** The next point that leaves the device the time to get there. */
  #findTarget(fromMs: number): { point: PatternPoint; atMs: number } | undefined {
    const { points, durationMs, loop } = this.#options.pattern;
    const earliestMs = fromMs + this.#stepMs;
    const cycle = loop ? Math.floor(earliestMs / durationMs) : 0;
    const point = points[countUntil(points, (point) => cycle * durationMs + point.atMs < earliestMs)];
    if (point) return { point, atMs: cycle * durationMs + point.atMs };
    if (loop) return { point: points[0]!, atMs: (cycle + 1) * durationMs + points[0]!.atMs };
    // Where it ends matters, even if it gets there a little late.
    const last = points.at(-1)!;
    return last.atMs > fromMs || fromMs === 0 ? { point: last, atMs: earliestMs } : undefined;
  }

  #sample(atMs: number, read: (point: PatternPoint) => number): number {
    const { points, interpolation } = this.#options.pattern;
    const count = countUntil(points, (point) => point.atMs <= atMs);
    const before = points[Math.max(0, count - 1)]!;
    const after = points[count];
    if (!after || count === 0 || interpolation === 'step') return read(before);
    const progress = (atMs - before.atMs) / (after.atMs - before.atMs);
    return read(before) + (read(after) - read(before)) * progress;
  }

  #toFramePoint(sample: (read: (point: PatternPoint) => number) => number, durationMs: number): FramePoint {
    const { capability, rules, companions, pattern } = this.#options;
    const values: Record<string, number> = {};
    for (const { capability: companion, rules: companionRules } of companions) {
      const { key } = companion;
      const isInPattern = pattern.points[0]!.with?.[key] !== undefined;
      const value = isInPattern
        ? this.#shape(companion, companionRules, sample((point) => point.with![key]!), durationMs)
        : companionRules.current();
      if (value !== undefined) values[key] = value;
    }
    return { value: this.#shape(capability, rules, sample((point) => point.value), durationMs), durationMs, with: values };
  }

  /** The same treatment as a command: on a step, under the ceilings, and not rising too fast. */
  #shape(capability: NumericCapability, rules: ValueRules, wanted: number, durationMs: number): number {
    const target = rules.limit(snap(capability, wanted));
    const maxRise = rules.maxRise();
    if (maxRise === undefined) {
      this.#rises.set(capability.key, target);
      return target;
    }
    const from = this.#rises.get(capability.key) ?? rules.current() ?? restOf(capability);
    const value = riseTowards(capability, from, target, (maxRise * durationMs) / 1000);
    this.#rises.set(capability.key, value);
    return value === target ? target : snap(capability, value, 'towards rest');
  }
}

/** How many of the first points satisfy a condition that, once false, stays so. */
function countUntil(points: readonly PatternPoint[], isBefore: (point: PatternPoint) => boolean): number {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (isBefore(points[middle]!)) low = middle + 1;
    else high = middle;
  }
  return low;
}
