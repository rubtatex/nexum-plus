import type { Capability, CapabilityValue, Delivery, FramePoint } from '@nexumplus/sdk';
import { ApiError } from '../api/errors.ts';
import type { PatternPlayer } from './pattern.ts';
import { isNumeric, restOf, riseTowards, snap } from './values.ts';

const RAMP_TICK_MS = 100;
/** Frames in a row that did not leave. */
const MAX_FAILURES = 3;
/** A rise is announced once its first step has left, or after that time when it is too slow to have one. */
const RISE_ANSWER_MS = 2_000;

export type CommandDelivery = Delivery | 'ramping' | 'superseded';

export interface OutputOptions {
  capability: Capability;
  minIntervalMs: number;
  /** Rejects when it was not sent, or with `DeliveryTimeout` when nobody knows. */
  send: (value: CapabilityValue, durationMs: number | undefined) => Promise<Delivery>;
  /** Same, for points of a pattern. Absent when the device is sent ordinary commands instead. */
  play?: ((points: FramePoint[]) => Promise<Delivery>) | undefined;
  /** Lowers a value to the limits of the moment. */
  limit: (value: CapabilityValue) => CapabilityValue;
  /** Highest rise per second at the moment, if any. */
  maxRise: () => number | undefined;
  /** When a pattern may start, so that those of one device go together. */
  alignStart: (earliestAt: number, frameMs: number) => number;
  onValue: (value: CapabilityValue) => void;
  /** Called when a pattern starts, and with undefined when it no longer plays. */
  onPlaying: (player: PatternPlayer | undefined) => void;
  onError: (error: unknown) => void;
}

interface Request {
  value: CapabilityValue;
  durationMs: number | undefined;
  resolve: (delivery: CommandDelivery) => void;
  reject: (error: unknown) => void;
  /** Lowers it further, to what whoever asked for it may use at the moment. */
  limit?: ((value: CapabilityValue) => CapabilityValue) | undefined;
  /** When whoever asked must know that it rises, on the clock of `performance.now()`. */
  answerAt?: number;
}

interface Playback {
  readonly player: PatternPlayer;
  readonly resolve: (delivery: CommandDelivery) => void;
  readonly reject: (error: unknown) => void;
  /** On the clock of `performance.now()`. Undefined until the first frame is planned. */
  startedAt: number | undefined;
  /** From the start. */
  dueMs: number;
  hasBegun: boolean;
  failures: number;
}

/** The integration did not answer: the command may or may not have reached the device. */
export class DeliveryTimeout extends ApiError {
  constructor() {
    super(504, 'delivery_timeout', 'The device did not answer in time');
  }
}

/**
 * Sends the values of one capability, never faster than the device accepts. Only the latest wanted
 * value is kept: those it replaces before they could leave are dropped, not queued. A pattern is one more
 * wanted thing: a later value replaces it, and it replaces an earlier one.
 */
export class Output {
  readonly #options: OutputOptions;
  /** What the device is believed to have; null when unknown. */
  #current: CapabilityValue = null;
  #wanted: Request | undefined;
  /** Never at the same time as `#wanted`. */
  #playback: Playback | undefined;
  #sending: Request | undefined;
  #isBusy = false;
  /** What is being sent, and whether the device said what it has since. */
  #inFlight: { value: CapabilityValue; isOutdated: boolean } | undefined;
  #nextSendAt = -Infinity;
  #timer: NodeJS.Timeout | undefined;
  /** Where a rise has got to, before rounding to a step. */
  #rise: { value: number; at: number } | undefined;
  #activeTimer: NodeJS.Timeout | undefined;
  /** Going back to the safe value because it was active for too long. */
  #isReturning = false;
  /** Incremented to disregard whatever is still being sent. */
  #generation = 0;

  constructor(options: OutputOptions) {
    this.#options = options;
  }

  get current(): CapabilityValue {
    return this.#current;
  }

  /** Whether a command is on its way, so that nobody can tell what the device has. */
  get isSending(): boolean {
    return this.#isBusy;
  }

  get playingSince(): number | undefined {
    return this.#playback?.startedAt;
  }

  get isPlaying(): boolean {
    return this.#playback !== undefined;
  }

  /** Whether something asked for has yet to be sent, a part of it at least. */
  get isUnderWay(): boolean {
    return this.#playback !== undefined || this.#wanted !== undefined;
  }

  submit(value: CapabilityValue, durationMs?: number, limit?: Request['limit']): Promise<CommandDelivery> {
    if (this.#isReturning && value !== this.#options.capability.safeValue) return Promise.reject(this.#returning());
    this.#endPlayback();
    const { capability } = this.#options;
    // A move the server decides on must not be made at full speed.
    const duration = durationMs ?? (capability.kind === 'position' ? capability.duration.default : undefined);
    return new Promise((resolve, reject) => {
      this.#wanted?.resolve('superseded');
      this.#wanted = { value, durationMs: duration, resolve, reject, limit };
      this.#pump();
    });
  }

  /** Resolves once the first frame has left. */
  play(player: PatternPlayer): Promise<CommandDelivery> {
    if (this.#isReturning) return Promise.reject(this.#returning());
    this.#endPlayback();
    return new Promise((resolve, reject) => {
      this.#wanted?.resolve('superseded');
      this.#wanted = undefined;
      this.#clearTimer();
      const isFirst = { startedAt: undefined, dueMs: 0, hasBegun: false, failures: 0 };
      this.#playback = { player, resolve, reject, ...isFirst };
      this.#options.onPlaying(player);
      this.#pump();
    });
  }

  /** Sends nothing more of the pattern: the device stays where it is, or where it goes. */
  endPattern(): void {
    this.#endPlayback();
    // Whoever was fed must be told what to hold.
    const { play, capability } = this.#options;
    if (play && capability.kind === 'level' && this.#current !== null) this.impose(this.#current);
  }

  /** Same, and drops the value waiting to be sent: a rise stops where it is. */
  cancel(): void {
    this.#wanted?.resolve('superseded');
    this.#wanted = undefined;
    this.#rise = undefined;
    this.#clearTimer();
    if (this.#playback) this.endPattern();
  }

  /** The server decides on a value by itself: nobody waits for the outcome. */
  impose(value: CapabilityValue): void {
    this.submit(value).catch(this.#options.onError);
  }

  /** Takes note of a value that did not come from a command. */
  setCurrent(value: CapabilityValue): void {
    // Hearing what is already believed changes nothing to a rise.
    if (value !== (this.#inFlight ?? { value: this.#current }).value) this.#rise = undefined;
    if (this.#inFlight) this.#inFlight.isOutdated = true;
    this.#note(value);
  }

  /** Same, when what was under way no longer applies. A command that asks for less still does. */
  override(value: CapabilityValue): void {
    this.#endPlayback();
    if (this.#wanted && !this.#isLess(this.#wanted.value, value)) {
      this.#wanted.resolve('superseded');
      this.#wanted = undefined;
      this.#clearTimer();
    }
    this.#rise = undefined;
    this.setCurrent(value);
  }

  /** Call when limits became stricter: a value above them is lowered at once. */
  applyLimits(): void {
    if (this.#playback) {
      this.#hastenMove(this.#playback);
      return;
    }
    if (this.#wanted || this.#current === null) return;
    const allowed = this.#options.limit(this.#current);
    if (allowed !== this.#current) this.impose(allowed);
  }

  /** Forgets everything waiting or being sent; whoever waits for it gets `error`. */
  reset(error: Error): void {
    this.#generation += 1;
    this.#endPlayback(error);
    this.#clearTimer();
    clearTimeout(this.#activeTimer);
    this.#activeTimer = undefined;
    this.#rise = undefined;
    this.#isBusy = false;
    this.#inFlight = undefined;
    this.#wanted?.reject(error);
    this.#sending?.reject(error);
    this.#wanted = undefined;
    this.#sending = undefined;
  }

  #pump(): void {
    if (this.#isBusy || this.#timer) return;
    if (this.#playback) {
      this.#pumpPlayback(this.#playback);
      return;
    }
    if (!this.#wanted) return;
    const wait = this.#nextSendAt - performance.now();
    if (wait > 0) {
      this.#pumpIn(wait);
      return;
    }
    const request = this.#wanted;
    // Limits may have changed since the command was accepted.
    const target = this.#options.limit(request.limit ? request.limit(request.value) : request.value);
    const next = this.#nextStep(target);
    if (next === target) {
      this.#wanted = undefined;
      this.#sending = request;
    } else {
      const now = performance.now();
      request.answerAt ??= now + RISE_ANSWER_MS;
      if (now >= request.answerAt) request.resolve('ramping');
      if (next === this.#current) {
        this.#pumpIn(RAMP_TICK_MS);
        return;
      }
    }
    void this.#send(next, request);
  }

  #pumpPlayback(playback: Playback): void {
    const { player } = playback;
    const now = performance.now();
    playback.startedAt ??= this.#options.alignStart(Math.max(now, this.#nextSendAt), player.frameMs);
    const dueAt = playback.startedAt + playback.dueMs;
    // Frames follow the clock and nothing else. Ordinary commands keep their distance.
    const wait = (this.#options.play ? dueAt : Math.max(dueAt, this.#nextSendAt)) - now;
    if (wait > 0) {
      this.#pumpIn(wait);
      return;
    }
    const frame = player.frameAt(now - playback.startedAt, playback.dueMs);
    if (!frame) {
      this.#endPlayback();
      // Whoever was fed must be told what to hold. A position is already where it goes.
      const isHeld = this.#options.capability.kind === 'position' || (!this.#options.play && this.#current === player.lastValue);
      if (!isHeld) {
        const limit = (value: CapabilityValue) => (typeof value === 'number' ? player.limit(value) : value);
        this.submit(player.lastValue, undefined, limit).catch(this.#options.onError);
      }
      return;
    }
    playback.dueMs = frame.nextAtMs;
    void this.#sendFrame(playback, frame.points);
  }

  async #sendFrame(playback: Playback, points: FramePoint[]): Promise<void> {
    const generation = this.#generation;
    const { play, send, minIntervalMs, capability } = this.#options;
    const { value, durationMs } = points.at(-1)!;
    const isMove = capability.kind === 'position';
    this.#isBusy = true;
    const inFlight = (this.#inFlight = { value, isOutdated: false });
    try {
      let delivery: CommandDelivery = 'confirmed';
      // An ordinary level is only told what changes.
      if (play || isMove || value !== this.#current || !playback.hasBegun) {
        this.#nextSendAt = performance.now() + minIntervalMs;
        delivery = await (play ? play(points) : send(value, isMove ? durationMs : undefined));
      }
      if (generation !== this.#generation) return;
      playback.failures = 0;
      playback.hasBegun = true;
      playback.resolve(delivery);
      this.#rise = undefined;
      if (!inFlight.isOutdated) this.#note(value);
    } catch (error) {
      if (generation !== this.#generation) return;
      if (error instanceof DeliveryTimeout) this.#note(null);
      playback.failures += 1;
      if (this.#playback === playback && (!playback.hasBegun || playback.failures >= MAX_FAILURES)) {
        this.#endPlayback(error);
        this.#options.onError(error);
        // It would keep a value that was only meant for a moment.
        if (playback.hasBegun && capability.safeValue !== null) this.impose(capability.safeValue);
      }
    }
    this.#inFlight = undefined;
    this.#isBusy = false;
    this.#pump();
  }

  /** A move may last for minutes: a new ceiling must not wait for the next one. */
  #hastenMove(playback: Playback): void {
    if (this.#options.capability.kind !== 'position' || playback.startedAt === undefined) return;
    playback.dueMs = Math.max(0, Math.min(playback.dueMs, performance.now() - playback.startedAt));
    this.#clearTimer();
    this.#pump();
  }

  #endPlayback(error?: unknown): void {
    const playback = this.#playback;
    if (!playback) return;
    this.#playback = undefined;
    this.#clearTimer();
    if (error === undefined) playback.resolve('superseded');
    else playback.reject(error);
    this.#options.onPlaying(undefined);
  }

  #clearTimer(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /** Otherwise a client that never stops sending would keep it active for ever. */
  #returning(): ApiError {
    const { key } = this.#options.capability;
    return new ApiError(409, 'active_too_long', `"${key}" is going back to its safe value`);
  }

  #pumpIn(delayMs: number): void {
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#pump();
    }, delayMs);
  }

  async #send(value: CapabilityValue, request: Request): Promise<void> {
    const generation = this.#generation;
    const { minIntervalMs } = this.#options;
    const isRising = request === this.#wanted;
    this.#isBusy = true;
    const inFlight = (this.#inFlight = { value, isOutdated: false });
    this.#nextSendAt = performance.now() + Math.max(minIntervalMs, isRising ? RAMP_TICK_MS : 0);
    try {
      const delivery = await this.#options.send(value, request.durationMs);
      if (generation !== this.#generation) return;
      this.#inFlight = undefined;
      if (!isRising) this.#rise = undefined;
      if (!inFlight.isOutdated) this.#note(value);
      request.resolve(isRising ? 'ramping' : delivery);
      // They may have been lowered while this value was on its way.
      this.applyLimits();
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#inFlight = undefined;
      this.#rise = undefined;
      this.#note(error instanceof DeliveryTimeout ? null : this.#current);
      // A newer command, if any, goes on.
      if (this.#wanted === request) this.#wanted = undefined;
      // Whoever asked for a rise only learns that it could not begin.
      if (isRising) this.#options.onError(error);
      request.reject(error);
    }
    this.#sending = undefined;
    this.#isBusy = false;
    this.#pump();
  }

  /** Whether `value` is no further from rest than `than`, on the same side. */
  #isLess(value: CapabilityValue, than: CapabilityValue): boolean {
    const { capability } = this.#options;
    if (capability.safeValue !== null && value === capability.safeValue) return true;
    if (!isNumeric(capability) || typeof value !== 'number') return false;
    const rest = restOf(capability);
    if (value === rest) return true;
    if (typeof than !== 'number' || Math.sign(value - rest) !== Math.sign(than - rest)) return false;
    return Math.abs(value - rest) <= Math.abs(than - rest);
  }

  #note(value: CapabilityValue): void {
    if (this.#options.capability.kind === 'action') return;
    this.#current = value;
    this.#options.onValue(value);
    this.#watchActivity();
  }

  /** The target itself, or the value a limited rise allows now. */
  #nextStep(target: CapabilityValue): CapabilityValue {
    const { capability } = this.#options;
    const maxRise = this.#options.maxRise();
    if (maxRise === undefined || typeof target !== 'number' || !isNumeric(capability)) return target;

    const now = performance.now();
    const from = typeof this.#current === 'number' ? this.#current : restOf(capability);
    this.#rise ??= { value: from, at: now };
    // A slow link must not turn into one large jump.
    const elapsedMs = Math.min(now - this.#rise.at, 2 * Math.max(RAMP_TICK_MS, this.#options.minIntervalMs));
    const value = riseTowards(capability, this.#rise.value, target, (maxRise * elapsedMs) / 1000);
    if (value === target) return target;
    this.#rise = { value, at: now };
    return snap(capability, value, 'towards rest');
  }

  /** Brings the capability back once it has been away from its safe value for as long as allowed. */
  #watchActivity(): void {
    const { capability } = this.#options;
    const maxActiveMs = capability.limits?.maxActiveMs;
    if (!maxActiveMs || capability.safeValue === null) return;
    if (this.#current === capability.safeValue) {
      clearTimeout(this.#activeTimer);
      this.#activeTimer = undefined;
    } else {
      this.#activeTimer ??= setTimeout(() => {
        this.#activeTimer = undefined;
        this.#isReturning = true;
        this.submit(capability.safeValue)
          .catch(this.#options.onError)
          .finally(() => {
            this.#isReturning = false;
          });
      }, maxActiveMs);
    }
  }
}
