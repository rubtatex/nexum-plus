/** As the server writes it: samples of 16 bits, after a header of this length. */
const HEADER_BYTES = 44;
/** How much is gathered before it plays: little at first, so that speech starts at once. */
const FIRST_PART_S = 0.1;
const PART_S = 0.25;
/** Read no further ahead than this. A page in the background is only woken once in a while. */
const AHEAD_S = 10;
/** Before the first part, and after a hole: what is scheduled in the past is cut. */
const MARGIN_S = 0.05;
/** Browsers never say that they refuse to start: they only wait. */
const UNLOCK_TIMEOUT_MS = 300;

export interface PlayerEvents {
  /** `blocked`: the browser waits for a click. */
  onReport: (stream: string, state: 'started' | 'ended' | 'failed', reason?: 'blocked' | 'failed') => void;
  /** Whether a sound would be heard now, without a click. */
  onReady: (isReady: boolean) => void;
}

interface Playing {
  readonly aborter: AbortController;
  readonly parts: Set<AudioBufferSourceNode>;
}

/** Plays the streams the server sends to this page, each from its first samples on. */
export class Player {
  readonly #events: PlayerEvents;
  readonly #playing = new Map<string, Playing>();
  #context: AudioContext | undefined;

  constructor(events: PlayerEvents) {
    this.#events = events;
  }

  get isReady(): boolean {
    return this.#context?.state === 'running';
  }

  /** Call it from a click when the browser asks for one. Resolves to whether sounds will be heard. */
  async unlock(): Promise<boolean> {
    const context = this.#open();
    if (!context) return false;
    if (context.state !== 'running') {
      await Promise.race([context.resume().catch(() => {}), wait(UNLOCK_TIMEOUT_MS)]);
    }
    return this.isReady;
  }

  async play(stream: string, url: string): Promise<void> {
    const playing: Playing = { aborter: new AbortController(), parts: new Set() };
    this.#playing.set(stream, playing);
    const isReady = await this.unlock();
    if (this.#playing.get(stream) !== playing) return;
    if (!isReady) return this.#fail(stream, 'blocked');
    try {
      await this.#stream(this.#context!, playing, url, () => this.#events.onReport(stream, 'started'));
      if (this.#playing.get(stream) !== playing) return;
      this.#playing.delete(stream);
      this.#events.onReport(stream, 'ended');
    } catch {
      if (this.#playing.get(stream) === playing) this.#fail(stream, 'failed');
    }
  }

  /** At once, and without a word: whoever asks knows. */
  stop(stream: string): void {
    const playing = this.#playing.get(stream);
    if (!playing) return;
    this.#playing.delete(stream);
    playing.aborter.abort();
    for (const part of playing.parts) part.stop();
  }

  silence(): void {
    for (const stream of [...this.#playing.keys()]) this.stop(stream);
  }

  #fail(stream: string, reason: 'blocked' | 'failed'): void {
    this.stop(stream);
    this.#events.onReport(stream, 'failed', reason);
  }

  #open(): AudioContext | undefined {
    if (!this.#context && 'AudioContext' in window) {
      const context = new AudioContext();
      context.addEventListener('statechange', () => {
        // A phone call, for instance: what was left would be heard at an unexpected moment.
        if (!this.isReady) for (const stream of [...this.#playing.keys()]) this.#fail(stream, 'blocked');
        this.#events.onReady(this.isReady);
      });
      this.#context = context;
    }
    return this.#context;
  }

  async #stream(context: AudioContext, { aborter: { signal }, parts }: Playing, url: string, onStarted: () => void): Promise<void> {
    const response = await fetch(url, { signal });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    const reader = response.body.getReader();
    let format: { rate: number; channels: number } | undefined;
    let bytes = new Uint8Array(0);
    let next = 0;
    let isOver = false;
    while (!isOver) {
      const { done, value } = await reader.read();
      isOver = done;
      if (value) bytes = join(bytes, value);
      if (!format) {
        if (bytes.length < HEADER_BYTES) continue;
        const header = new DataView(bytes.buffer, bytes.byteOffset);
        format = { channels: header.getUint16(22, true), rate: header.getUint32(24, true) };
        bytes = bytes.slice(HEADER_BYTES);
      }
      const { rate, channels } = format;
      const frames = Math.floor(bytes.length / (2 * channels));
      if (frames === 0 || (!isOver && frames < rate * (next === 0 ? FIRST_PART_S : PART_S))) continue;

      const part = context.createBufferSource();
      part.buffer = toBuffer(context, bytes, frames, format);
      part.connect(context.destination);
      parts.add(part);
      part.addEventListener('ended', () => parts.delete(part));
      if (next === 0) onStarted();
      next = Math.max(next, context.currentTime + MARGIN_S);
      part.start(next);
      next += frames / rate;
      bytes = bytes.slice(frames * 2 * channels);

      while (next - context.currentTime > AHEAD_S) {
        await wait(500);
        signal.throwIfAborted();
      }
    }
    if (!format) throw new Error('No sound');
    // The last one ends last.
    const last = [...parts].at(-1);
    if (last) await new Promise((resolve) => last.addEventListener('ended', resolve, { once: true }));
  }
}

function toBuffer(context: AudioContext, bytes: Uint8Array, frames: number, { rate, channels }: { rate: number; channels: number }): AudioBuffer {
  const buffer = context.createBuffer(channels, frames, rate);
  const samples = new DataView(bytes.buffer, bytes.byteOffset);
  for (let channel = 0; channel < channels; channel += 1) {
    const output = buffer.getChannelData(channel);
    for (let frame = 0; frame < frames; frame += 1) output[frame] = samples.getInt16((frame * channels + channel) * 2, true) / 0x8000;
  }
  return buffer;
}

function join(first: Uint8Array, second: Uint8Array): Uint8Array<ArrayBuffer> {
  const joined = new Uint8Array(first.length + second.length);
  joined.set(first);
  joined.set(second, first.length);
  return joined;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
