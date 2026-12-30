import {
  TransportError,
  type CapabilityValue,
  type Delivery,
  type DriverCommand,
  type FramePoint,
  type PatternFrame,
  type ReportedValues,
} from '@nexumplus/sdk';
import { DEFAULT_HZ, DEFAULT_WAVEFORM } from './descriptors.ts';
import {
  CHANNELS,
  FRAME_MS,
  MAX_STRENGTH,
  type Channel,
  type CoyoteLink,
  type Frame,
  type PerChannel,
  type Pulse,
} from './link.ts';
import { NO_WAVEFORM, sampleWaveform } from './waveforms.ts';

/** Both channels of a pattern come in two calls: how long the second one is waited for. */
const GATHER_MS = 5;
/** A little less than a frame, so that two clocks that started apart come together. */
const MIN_SPACING_MS = 90;
/** How late a frame of a pattern may be before its channel goes silent. */
const LATENESS_MS = 30;
const ANSWER_TIMEOUT_MS = 500;
/** A stop is given 1.5 seconds in all. */
const STOP_ATTEMPTS = 3;
const STOP_ANSWER_TIMEOUT_MS = 300;
/** Frames in a row that did not leave: the link is dead even if nobody said so. */
const MAX_FAILURES = 3;

interface Wanted {
  value: number;
  /** Absent when nobody waits for it. */
  resolve?: (delivery: Delivery) => void;
  reject?: (error: Error) => void;
}

interface ChannelState {
  /** What was sent last, or what the device said since. */
  strength: number;
  /** What the server believes, or will once its command is done. */
  told: number;
  wanted: Wanted | undefined;
  /**
   * Whether the server asked for some output since the connection or the last stop. Until then, a wheel
   * turned on the device is brought back to 0: a general stop holds.
   */
  isArmed: boolean;
  waveform: string;
  /** When it began. Undefined while nothing is output. */
  waveformSince: number | undefined;
  hz: number;
  /** What pulses have when there is neither waveform nor pattern. */
  held: number;
  isStreaming: boolean;
  /** The next frame of the pattern, once received and until it is sent. */
  points: FramePoint[] | undefined;
}

/** Strengths that were sent and not yet answered: the device takes one change at a time. */
interface Pending {
  strengths: Frame['strengths'];
  settle: (strengths: PerChannel<number> | undefined) => void;
}

export interface CoyoteBoxOptions {
  report: (values: ReportedValues) => void;
  onError: (error: unknown) => void;
}

/**
 * Turns what the server asks for into a message every 100 ms, whatever the generation. Nothing is sent while
 * both channels are at 0, after a last message that says so. Moments are computed from the previous one, so
 * that delays never add up, and one that is missed is skipped.
 */
export class CoyoteBox {
  readonly #options: CoyoteBoxOptions;
  readonly #channels: PerChannel<ChannelState> = { a: createChannel(), b: createChannel() };
  #ceilings: PerChannel<number> = { a: MAX_STRENGTH, b: MAX_STRENGTH };
  #link: CoyoteLink | undefined;
  #pending: Pending | undefined;
  #stopping: Promise<Delivery> | undefined;
  #timer: NodeJS.Timeout | undefined;
  /** On the clock of `performance.now()`. */
  #nextAt = 0;
  #lastAt = -Infinity;
  #isSending = false;
  /** Whether the last message said that there is no output. */
  #isSilent = true;
  #failures = 0;

  constructor(options: CoyoteBoxOptions) {
    this.#options = options;
  }

  /** Resolves once the device is at 0. What it had before is not kept. */
  async attach(link: CoyoteLink): Promise<void> {
    this.detach();
    await link.open({
      onStrength: (strengths, isAnswer) => {
        if (this.#link === link) this.#onStrength(strengths, isAnswer);
      },
      onBattery: (battery) => this.#options.report({ attributes: { battery } }),
    });
    let told;
    do {
      told = this.#ceilings;
      await link.setCeilings?.(told);
      // Changed meanwhile.
    } while (told !== this.#ceilings);
    this.#link = link;
    await this.stop();
  }

  /** The link is lost, or about to be closed. */
  detach(): void {
    this.#link = undefined;
    this.#silence(closed());
    this.#isSending = false;
    this.#failures = 0;
    this.#lastAt = -Infinity;
    for (const channel of CHANNELS) {
      this.#channels[channel].strength = 0;
      this.#channels[channel].told = 0;
    }
  }

  read(): Record<string, CapabilityValue> {
    const values: Record<string, CapabilityValue> = {};
    for (const channel of CHANNELS) {
      const { strength, waveform, hz, held } = this.#channels[channel];
      values[`channel_${channel}`] = strength;
      values[`waveform_${channel}`] = waveform;
      values[`frequency_${channel}`] = hz;
      values[`pulse_${channel}`] = held;
    }
    return values;
  }

  /** Strengths never exceeded, by the wheels of the device either. */
  async setCeilings(ceilings: PerChannel<number>): Promise<void> {
    this.#ceilings = { ...ceilings };
    for (const channel of CHANNELS) this.#enforce(channel);
    this.#wake();
    await this.#link?.setCeilings?.(this.#ceilings);
  }

  async receive({ capability, value }: DriverCommand): Promise<Delivery> {
    this.#requireLink();
    const { name, channel } = parseKey(capability);
    const state = this.#channels[channel];
    switch (name) {
      case 'channel':
        return this.#setStrength(channel, Number(value));
      case 'waveform':
        state.waveform = String(value);
        state.waveformSince = undefined;
        if (state.waveform !== NO_WAVEFORM && state.held !== 0) this.#letGo(channel);
        break;
      case 'frequency':
        state.hz = Number(value);
        break;
      default:
        // Also what follows the last frame of a pattern: a waveform then takes over again.
        state.isStreaming = false;
        state.points = undefined;
        state.held = Number(value);
        if (state.waveform !== NO_WAVEFORM && state.held !== 0) this.#letGo(channel);
    }
    // In force from the next message.
    return 'sent';
  }

  /** The points leave with the next message, along with those of the other channel. */
  async play({ capability, points }: PatternFrame): Promise<Delivery> {
    this.#requireLink();
    const state = this.#channels[parseKey(capability).channel];
    state.isStreaming = true;
    state.points = points;
    if (this.#isActive()) {
      const at = Math.max(performance.now() + GATHER_MS, this.#lastAt + MIN_SPACING_MS);
      if (!this.#timer || at < this.#nextAt) this.#schedule(at);
    }
    return 'sent';
  }

  /** Everything at 0, at once and without waiting for what was under way. Asked again until it is answered. */
  stop(): Promise<Delivery> {
    this.#stopping ??= this.#stop().finally(() => {
      this.#stopping = undefined;
      this.#wake();
    });
    return this.#stopping;
  }

  async #stop(): Promise<Delivery> {
    this.#silence(new TransportError('failed', 'Everything was stopped'));
    for (let attempt = 0; attempt < STOP_ATTEMPTS; attempt += 1) {
      const link = this.#requireLink();
      const strengths = { a: 0, b: 0 };
      const answer = this.#expectAnswer(strengths, STOP_ANSWER_TIMEOUT_MS);
      this.#lastAt = performance.now();
      await link.send({ strengths, pulses: { a: undefined, b: undefined } });
      const actual = await answer;
      if (actual?.a === 0 && actual.b === 0) return 'confirmed';
    }
    return 'sent';
  }

  // --- Strengths

  #setStrength(channel: Channel, value: number): Promise<Delivery> {
    const state = this.#channels[channel];
    if (value > 0) state.isArmed = true;
    return new Promise((resolve, reject) => {
      state.wanted?.reject?.(new TransportError('failed', 'Replaced by a later value'));
      state.wanted = { value: Math.min(value, this.#ceilings[channel]), resolve, reject };
      this.#wake();
    });
  }

  /** Lowers what the device has, or is about to have, to what is allowed. */
  #enforce(channel: Channel): void {
    const state = this.#channels[channel];
    const allowed = state.isArmed ? this.#ceilings[channel] : 0;
    if (state.wanted) state.wanted.value = Math.min(state.wanted.value, allowed);
    else if (state.strength > allowed) state.wanted = { value: allowed };
  }

  #onStrength(strengths: PerChannel<number>, isAnswer: boolean): void {
    for (const channel of CHANNELS) {
      // Said before the change that is under way.
      if (!isAnswer && this.#pending?.strengths[channel] !== undefined) continue;
      this.#channels[channel].strength = strengths[channel];
    }
    if (isAnswer) this.#pending?.settle(strengths);
    if (this.#pending) return;
    for (const channel of CHANNELS) this.#enforce(channel);
    this.#wake();
    this.#tellStrengths();
  }

  #tellStrengths(): void {
    const capabilities: Record<string, CapabilityValue> = {};
    for (const channel of CHANNELS) {
      const state = this.#channels[channel];
      if (state.strength === state.told) continue;
      state.told = state.strength;
      capabilities[`channel_${channel}`] = state.strength;
    }
    if (Object.keys(capabilities).length > 0) this.#options.report({ capabilities });
  }

  /** Takes the strengths about to be sent for granted. Resolves with undefined when no answer comes. */
  #expectAnswer(strengths: Frame['strengths'], timeoutMs: number): Promise<PerChannel<number> | undefined> {
    for (const channel of CHANNELS) {
      const state = this.#channels[channel];
      state.strength = strengths[channel] ?? state.strength;
    }
    return new Promise((resolve) => {
      const pending: Pending = {
        strengths,
        settle: (actual) => {
          clearTimeout(timer);
          if (this.#pending === pending) this.#pending = undefined;
          resolve(actual);
        },
      };
      const timer = setTimeout(() => pending.settle(undefined), timeoutMs);
      this.#pending = pending;
    });
  }

  // --- The rhythm

  /** Whether some channel outputs, or is about to. */
  #isActive(): boolean {
    return CHANNELS.some((channel) => this.#levelOf(channel) > 0);
  }

  /** The strength a channel is at once the next message has left. */
  #levelOf(channel: Channel): number {
    const { isArmed, strength, wanted } = this.#channels[channel];
    if (!isArmed) return 0;
    return !this.#pending && wanted ? wanted.value : strength;
  }

  #wake(): void {
    if (!this.#link || this.#timer) return;
    const isNeeded = this.#isActive() || CHANNELS.some((channel) => this.#channels[channel].wanted);
    if (isNeeded) this.#schedule(Math.max(performance.now(), this.#lastAt + MIN_SPACING_MS));
  }

  #schedule(at: number): void {
    clearTimeout(this.#timer);
    this.#nextAt = at;
    this.#timer = setTimeout(() => this.#tick(), Math.max(0, at - performance.now()));
  }

  #tick(): void {
    this.#timer = undefined;
    const link = this.#link;
    if (!link) return;
    const now = performance.now();
    // Late by whole messages: those are gone.
    const plannedAt = this.#nextAt + Math.floor(Math.max(0, now - this.#nextAt) / FRAME_MS) * FRAME_MS;
    if (this.#isSending) {
      this.#schedule(plannedAt + FRAME_MS);
      return;
    }

    const waiting = this.#pending ? [] : CHANNELS.filter((channel) => this.#channels[channel].wanted);
    const pulses = { a: this.#nextPulses('a', plannedAt), b: this.#nextPulses('b', plannedAt) };
    const isActive = this.#isActive();
    if (!isActive && this.#isSilent && waiting.length === 0) return;
    this.#isSilent = !isActive;
    this.#lastAt = now;
    void this.#send(link, pulses, waiting);

    const isFed = CHANNELS.some((channel) => this.#channels[channel].isStreaming && this.#levelOf(channel) > 0);
    // The frames of a pattern give the rhythm: this one is only there should they not come.
    this.#schedule(plannedAt + FRAME_MS + (isFed ? LATENESS_MS : 0));
  }

  async #send(link: CoyoteLink, pulses: Frame['pulses'], waiting: Channel[]): Promise<void> {
    const strengths: Frame['strengths'] = {};
    const requests = waiting.map((channel) => {
      const state = this.#channels[channel];
      const wanted = state.wanted!;
      state.wanted = undefined;
      strengths[channel] = wanted.value;
      const { told } = state;
      if (wanted.resolve) state.told = wanted.value;
      return { state, wanted, told };
    });
    const answer = requests.length > 0 ? this.#expectAnswer(strengths, ANSWER_TIMEOUT_MS) : undefined;
    const pending = this.#pending;
    this.#isSending = true;
    try {
      await link.send({ strengths, pulses });
      this.#failures = 0;
    } catch (error) {
      for (const { state, wanted, told } of requests) {
        state.told = told;
        wanted.reject?.(toError(error));
      }
      if (answer) pending?.settle(undefined);
      if (this.#link !== link) return;
      this.#options.onError(error);
      this.#failures += 1;
      if (this.#failures >= MAX_FAILURES) await link.close();
      return;
    } finally {
      if (this.#link === link) this.#isSending = false;
    }
    if (!answer) return;
    const isAnswered = (await answer) !== undefined;
    for (const { wanted } of requests) {
      if (this.#link !== link || (!isAnswered && this.#stopping)) {
        wanted.reject?.(closed());
        continue;
      }
      wanted.resolve?.(isAnswered ? 'confirmed' : 'sent');
    }
    this.#wake();
  }

  // --- The pulses

  #nextPulses(channel: Channel, at: number): Pulse[] | undefined {
    const state = this.#channels[channel];
    if (this.#levelOf(channel) === 0) {
      state.points = undefined;
      state.waveformSince = undefined;
      return undefined;
    }
    if (state.isStreaming) {
      const { points } = state;
      state.points = undefined;
      return points?.map(({ value, with: values }) => ({
        intensity: value,
        hz: values[`frequency_${channel}`] ?? state.hz,
      }));
    }
    const count = this.#link!.slicesPerFrame;
    const sliceMs = FRAME_MS / count;
    state.waveformSince ??= at;
    // The rhythm may have shifted by a little: a waveform is made of whole slices.
    const from = Math.round((at - state.waveformSince) / sliceMs) * sliceMs;
    const pulses = Array.from({ length: count }, (_, index) =>
      state.waveform === NO_WAVEFORM
        ? { intensity: state.held, hz: state.hz }
        : sampleWaveform(state.waveform, from + index * sliceMs, state.hz),
    );
    return pulses.every((pulse) => pulse !== undefined) ? pulses : undefined;
  }

  /** A waveform plays instead of the value held. */
  #letGo(channel: Channel): void {
    const state = this.#channels[channel];
    state.held = 0;
    if (!state.isStreaming) this.#options.report({ capabilities: { [`pulse_${channel}`]: 0 } });
  }

  // ---

  /** Forgets everything that would be output. */
  #silence(error: Error): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#isSilent = true;
    for (const channel of CHANNELS) {
      const state = this.#channels[channel];
      state.wanted?.reject?.(error);
      state.wanted = undefined;
      state.isArmed = false;
      state.isStreaming = false;
      state.points = undefined;
      state.waveformSince = undefined;
      state.held = 0;
    }
    this.#pending?.settle(undefined);
  }

  #requireLink(): CoyoteLink {
    if (!this.#link) throw closed();
    return this.#link;
  }
}

function createChannel(): ChannelState {
  return {
    strength: 0,
    told: 0,
    wanted: undefined,
    isArmed: false,
    waveform: DEFAULT_WAVEFORM,
    waveformSince: undefined,
    hz: DEFAULT_HZ,
    held: 0,
    isStreaming: false,
    points: undefined,
  };
}

/** `waveform_a`: the waveform of channel A. */
function parseKey(key: string): { name: string; channel: Channel } {
  return { name: key.slice(0, -2), channel: key.endsWith('b') ? 'b' : 'a' };
}

const closed = () => new TransportError('closed', 'The Coyote is not connected');

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
