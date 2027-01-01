import { PassThrough, Readable } from 'node:stream';
import type { AudioFormat, AudioOutput, AudioOutputHandle, EntryAudio, OutputPlayback, Sound, SoundHandle } from '../audio.ts';
import type { DeviceHandle } from '../device.ts';

/** One sound a device asked for. It is heard until its samples end, or the test decides otherwise. */
export class FakeSound {
  readonly deviceId: string;
  readonly format: AudioFormat;
  readonly handle: SoundHandle;
  isStopped = false;
  readonly #samples: Readable;
  readonly #heard: Buffer[] = [];
  #settle!: (error?: Error) => void;

  constructor(device: DeviceHandle, { format, samples }: Sound) {
    this.deviceId = device.id;
    this.format = format;
    this.#samples = samples;
    const ended = new Promise<void>((resolve, reject) => {
      this.#settle = (error) => {
        samples.destroy();
        if (error) reject(error);
        else resolve();
      };
    });
    // Whoever plays may not wait for it.
    ended.catch(() => {});
    this.handle = {
      stop: async () => {
        this.isStopped = true;
        this.#settle();
      },
      ended,
    };
    samples.on('data', (chunk: Buffer) => this.#heard.push(chunk));
    samples.on('end', () => this.#settle());
    samples.on('error', (error) => this.#settle(error));
  }

  /** What was heard so far. */
  get heard(): Buffer {
    return Buffer.concat(this.#heard);
  }

  /** As when every output failed: give an `AudioError`. */
  fail(error: Error): void {
    this.#samples.pause();
    this.#settle(error);
  }
}

/** An output an integration brought. */
export class FakeOutput {
  readonly output: AudioOutput;
  name: string;
  isAvailable = true;
  #playing: OutputPlayback | undefined;

  constructor(output: AudioOutput) {
    this.output = output;
    this.name = output.name;
  }

  /** Asks it to play these samples, as the server would: what it still plays is stopped first. The address given to a speaker leads nowhere. */
  async play(samples: Buffer, format: AudioFormat = { encoding: 's16le', sampleRate: 16_000, channels: 1 }): Promise<OutputPlayback> {
    await this.#playing?.stop();
    const playback = await this.output.play({
      format,
      openSamples: () => Readable.from([samples], { objectMode: false }).pipe(new PassThrough()),
      getUrl: (peer = '192.0.2.1') => `http://${peer}/fake.wav`,
    });
    this.#playing = playback;
    const forget = () => {
      if (this.#playing === playback) this.#playing = undefined;
    };
    playback.ended.then(forget, forget);
    return playback;
  }
}

/** Stands for the `audio` of an entry, for a test that calls `setup` by itself. */
export class FakeAudio implements EntryAudio {
  readonly sounds: FakeSound[] = [];
  /** By key. */
  readonly outputs = new Map<string, FakeOutput>();

  play(device: DeviceHandle, sound: Sound): SoundHandle {
    const played = new FakeSound(device, sound);
    this.sounds.push(played);
    return played.handle;
  }

  addOutput(output: AudioOutput): AudioOutputHandle {
    if (this.outputs.has(output.key)) throw new Error(`The output "${output.key}" is added twice`);
    const added = new FakeOutput(output);
    this.outputs.set(output.key, added);
    return {
      id: `integration:fake:${output.key}`,
      setAvailable: (isAvailable) => void (added.isAvailable = isAvailable),
      rename: (name) => void (added.name = name),
      remove: () => void this.outputs.delete(output.key),
    };
  }
}
