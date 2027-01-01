import type { Scalar } from '../state/topic-state.ts';
import { dayOf, sourceOf, suits } from './conditions.ts';
import { parseTime, startsByItself, type Trigger } from './content.ts';
import type { LiveValues } from './live-values.ts';

/** Devices that come back one after the other once the server has started are no event. */
const SETTLING_MS = 60_000;

interface Armed {
  triggers: readonly Trigger[];
  disarm: () => void;
}

/** Watches for what starts automations. Knows nothing of conditions, nor of whether one may start. */
export class Triggers {
  readonly #live: LiveValues;
  readonly #onFire: (automation: string, index: number) => void;
  readonly #armed = new Map<string, Armed>();
  readonly #createdAt = performance.now();
  /** Devices that were reachable since the server started. */
  readonly #seen = new Set<string>();
  #timer: NodeJS.Timeout | undefined;
  /** The last minute that was looked at: an hour that comes twice counts once. */
  #lastMinute = '';

  constructor(live: LiveValues, onFire: (automation: string, index: number) => void) {
    this.#live = live;
    this.#onFire = onFire;
  }

  /** `watched`: devices whose values must be fresh when one fires. Starts from the present: nothing is caught up. */
  arm(automation: string, triggers: readonly Trigger[], watched: ReadonlySet<string>): void {
    this.disarm(automation);
    if (!startsByItself({ triggers: [...triggers] })) return;
    const before = new Map<string, Scalar>();
    const disarm = this.#live.watch(watched, (device, changes, isNew) => {
      if (isNew) for (const key of [...before.keys()]) if (key.startsWith(`${device} `)) before.delete(key);
      const isFirst = changes.available === true && !this.#seen.has(device);
      const isSettling = isFirst && performance.now() - this.#createdAt < SETTLING_MS;
      const fired = isNew ? [] : triggers.flatMap((trigger, index) => (hasFired(trigger, device, before, changes, isSettling) ? [index] : []));
      if (isFirst) queueMicrotask(() => this.#seen.add(device));
      for (const [key, value] of Object.entries(changes)) before.set(`${device} ${key}`, value);
      if (fired[0] !== undefined) this.#onFire(automation, fired[0]);
    });
    this.#armed.set(automation, { triggers, disarm });
    this.#schedule();
  }

  disarm(automation: string): void {
    this.#armed.get(automation)?.disarm();
    this.#armed.delete(automation);
    this.#schedule();
  }

  noteEnd(automation: string, result: 'completed' | 'stopped' | 'failed'): void {
    for (const [id, { triggers }] of [...this.#armed]) {
      const index = triggers.findIndex((trigger) => 'automation' in trigger && trigger.automation === automation && (trigger.ends === 'any' || trigger.ends === result));
      if (index !== -1) this.#onFire(id, index);
    }
  }

  close(): void {
    for (const id of [...this.#armed.keys()]) this.disarm(id);
  }

  #schedule(): void {
    const isNeeded = [...this.#armed.values()].some(({ triggers }) => triggers.some((trigger) => 'time' in trigger));
    if (!isNeeded) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
      return;
    }
    // The minute under way began before anyone asked for it.
    this.#lastMinute ||= minuteOf(new Date());
    // A little late rather than a little early. The clock may be set at any time: read again each minute.
    this.#timer ??= setTimeout(() => this.#tick(), 60_000 - (Date.now() % 60_000) + 20);
  }

  #tick(): void {
    this.#timer = undefined;
    const now = new Date();
    const minute = minuteOf(now);
    const isNew = minute > this.#lastMinute || minute.slice(0, 10) !== this.#lastMinute.slice(0, 10);
    if (isNew) {
      this.#lastMinute = minute;
      const minutes = now.getHours() * 60 + now.getMinutes();
      for (const [id, { triggers }] of [...this.#armed]) {
        const index = triggers.findIndex((trigger) => 'time' in trigger && parseTime(trigger.time) === minutes && (trigger.days?.includes(dayOf(now)) ?? true));
        if (index !== -1) this.#onFire(id, index);
      }
    }
    this.#schedule();
  }
}

/** Only from one known value to another: what a device has when it comes back happened to nobody's knowledge. */
function hasFired(
  trigger: Trigger,
  device: string,
  before: ReadonlyMap<string, Scalar>,
  changes: Readonly<Record<string, Scalar>>,
  isSettling: boolean,
): boolean {
  if ('time' in trigger || 'automation' in trigger || 'button' in trigger) return false;
  if ('device' in trigger) {
    if (trigger.device !== device || changes.available === undefined) return false;
    const was = before.get(`${device} available`);
    if (trigger.becomes === 'unavailable') return was === true && changes.available === false;
    return was === false && changes.available === true && !isSettling;
  }
  const [source, key] = sourceOf(trigger);
  const after = changes[key];
  const was = before.get(`${device} ${key}`) ?? null;
  if (source !== device || after === undefined || after === null || was === null) return false;
  return 'changes' in trigger ? after !== was : suits(trigger, was) === false && suits(trigger, after) === true;
}

/** Local time, in an order that sorts. */
function minuteOf(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}
