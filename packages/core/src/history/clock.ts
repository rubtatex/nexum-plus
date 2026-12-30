import { MINUTE, SECOND } from './model.ts';

/** Beyond that, the clock was set rather than adjusted. */
const JUMP_MS = 30 * SECOND;
/** How long a clock that must be wrong may take to be set. After that there is no network, and it is all there is. */
const DOUBT_MS = 10 * MINUTE;
/** Before this server existed. */
const EPOCH = Date.UTC(2026, 0, 1);

export interface Jump {
  /** How far it went, on top of the time that passed. */
  byMs: number;
  /** It was known to be wrong, and went forward: what was recorded since the start happened later than was thought. */
  isCorrection: boolean;
}

/**
 * The time of what is recorded. A Raspberry Pi has no clock of its own: it starts from the time it was stopped at, or
 * from 1970, and jumps once the network tells the time. Time never goes back a little here; it jumps, or stands still.
 */
export class Clock {
  readonly #onJump: (jump: Jump) => void;
  #offset = Date.now() - performance.now();
  #last = 0;
  readonly #startedAt = performance.now();
  #isLate: boolean;

  constructor(onJump: (jump: Jump) => void) {
    this.#onJump = onJump;
    this.#isLate = Date.now() < EPOCH;
  }

  /** Whether the time is known to be wrong, and may soon be right. */
  get isDoubtful(): boolean {
    return this.#isLate && performance.now() - this.#startedAt < DOUBT_MS;
  }

  /** `time` was already reached before the server started. */
  noteReached(time: number): void {
    if (Date.now() < time) this.#isLate = true;
  }

  now(): number {
    const time = Date.now();
    const offset = time - performance.now();
    const byMs = offset - this.#offset;
    this.#offset = offset;
    if (Math.abs(byMs) > JUMP_MS) {
      const isCorrection = byMs > 0 && this.isDoubtful;
      if (byMs > 0) this.#isLate = false;
      this.#last = time;
      this.#onJump({ byMs, isCorrection });
      return time;
    }
    this.#last = Math.max(this.#last, time);
    return this.#last;
  }
}
