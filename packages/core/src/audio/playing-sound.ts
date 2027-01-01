import { AudioError, type AudioFormat, type SoundHandle } from '@nexumplus/sdk';
import { OutputFailure, type OutputFailureCode, type Playback } from './playback.ts';
import { SharedSamples } from './shared-samples.ts';
import type { Sound } from '@nexumplus/sdk';

/** What an output is doing with a sound; null once it has played it. */
export type OutputState = 'starting' | 'playing' | OutputFailureCode | null;

export interface PlayingSoundOptions {
  /** Which outputs, at this moment. */
  resolve: () => Promise<string[]>;
  /** Makes the output its own, and resolves once what played there is silent. False when a sound asked for later has it. */
  take: (output: string, sound: PlayingSound) => Promise<boolean>;
  /** It no longer plays there, whatever the reason. */
  release: (output: string, sound: PlayingSound) => void;
  open: (output: string, sound: PlayingSound, onStarted: () => void) => Promise<Playback>;
  onState: (output: string, state: OutputState) => void;
  onFailure: (output: string, failure: OutputFailure) => void;
  onEnd: () => void;
}

/** What a sound does with one of its outputs. */
interface Part {
  /** Another sound has taken its place. */
  isReplaced: boolean;
  playback: Playback | undefined;
  readonly over: Promise<void>;
}

/** One sound, from when it is asked to its end on every output. */
export class PlayingSound implements SoundHandle {
  readonly format: AudioFormat;
  readonly samples: SharedSamples;
  readonly ended: Promise<void>;
  readonly #options: PlayingSoundOptions;
  /** By output. Gone once it is over there. */
  readonly #parts = new Map<string, Part>();
  readonly #running: Promise<void>;
  #isOver = false;

  constructor({ format, samples }: Sound, options: PlayingSoundOptions) {
    this.format = format;
    this.#options = options;
    this.samples = new SharedSamples(samples, { frameBytes: format.channels * 2 });
    this.#running = this.#run();
    this.ended = Promise.race([this.#running, this.#failWithSource()]).finally(() => {
      this.#isOver = true;
      this.samples.close();
      options.onEnd();
    });
    // The source may not wait for it.
    this.ended.catch(() => {});
    this.#running.catch(() => {});
  }

  async stop(): Promise<void> {
    await this.#silence();
    // Including what was only being started.
    await this.#running.catch(() => {});
  }

  /** Another sound takes its place on this output, and there only: as if someone had stopped it there. Resolves once it is silent. */
  async giveWay(output: string): Promise<void> {
    const part = this.#parts.get(output);
    if (!part) return;
    part.isReplaced = true;
    await part.playback?.stop();
    // Including when it was only being started.
    await part.over;
  }

  /** Only settles, by rejecting, when the source breaks. */
  async #failWithSource(): Promise<void> {
    const error = await this.samples.settled;
    if (!error) return new Promise(() => {});
    void this.#silence();
    throw error;
  }

  async #silence(): Promise<void> {
    this.#isOver = true;
    await Promise.all([...this.#parts.values()].map(async ({ playback }) => playback?.stop()));
  }

  async #run(): Promise<void> {
    const outputs = await this.#options.resolve();
    const failures: OutputFailure[] = [];
    await Promise.all(
      outputs.map(async (output) => {
        try {
          await this.#playOn(output);
        } catch (error) {
          const failure = error instanceof OutputFailure ? error : new OutputFailure('failed', String(error));
          failures.push(failure);
          this.#options.onState(output, failure.code);
          this.#options.onFailure(output, failure);
        }
      }),
    );
    if (this.#isOver || failures.length < outputs.length) return;
    const reasons = failures.map(({ message }) => message).join('; ');
    if (failures.every(({ code }) => code === 'unavailable')) throw new AudioError('no_output', `Nothing to play it on: ${reasons}`);
    throw new AudioError('failed', `Every output failed: ${reasons}`);
  }

  async #playOn(output: string): Promise<void> {
    if (this.#isOver) return;
    const { promise: over, resolve: finish } = Promise.withResolvers<void>();
    const part: Part = { isReplaced: false, playback: undefined, over };
    const isUnwanted = () => this.#isOver || part.isReplaced;
    this.#parts.set(output, part);
    this.#options.onState(output, 'starting');
    try {
      if ((await this.#options.take(output, this)) && !isUnwanted()) {
        part.playback = await this.#options.open(output, this, () => this.#options.onState(output, 'playing'));
        if (isUnwanted()) await part.playback.stop();
        await part.playback.ended;
      }
    } catch (error) {
      // An output may complain about being cut, which is what was asked of it.
      if (!isUnwanted()) throw error;
    } finally {
      this.#parts.delete(output);
      this.#options.release(output, this);
      finish();
    }
    this.#options.onState(output, null);
  }
}
