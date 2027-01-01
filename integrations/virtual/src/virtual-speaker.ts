import type { AttributeValue, OutputPlayback, OutputSound } from '@nexumplus/sdk';

/** Hears what it is asked to play and makes no sound. It takes as long as a real one. */
export class VirtualSpeaker {
  readonly #report: (attributes: Record<string, AttributeValue>) => void;
  #playing = 0;
  #sounds = 0;
  #length = 0;

  constructor(report: (attributes: Record<string, AttributeValue>) => void) {
    this.#report = report;
  }

  read(): Record<string, AttributeValue> {
    return { speaker: this.#playing > 0 ? 'playing' : 'silent', sounds: this.#sounds, sound_length: this.#length };
  }

  /** A real one would rather be given `getUrl(address of the speaker)`, or send what it reads. */
  play({ format, openSamples }: OutputSound): OutputPlayback {
    const samples = openSamples();
    const startedAt = Date.now();
    const bytesPerSecond = format.sampleRate * format.channels * 2;
    let size = 0;
    let timer: NodeJS.Timeout | undefined;
    this.#playing += 1;
    this.#report(this.read());

    const { promise: heard, resolve, reject } = Promise.withResolvers<void>();
    samples.on('data', (chunk: Buffer) => (size += chunk.length));
    samples.on('end', () => (timer = setTimeout(resolve, Math.max(0, startedAt + (size / bytesPerSecond) * 1_000 - Date.now()))));
    samples.on('error', reject);
    const ended = heard.finally(() => {
      clearTimeout(timer);
      samples.destroy();
      this.#playing -= 1;
      this.#sounds += 1;
      this.#length = Math.round((size / bytesPerSecond) * 100) / 100;
      this.#report(this.read());
    });
    return { ended, stop: () => resolve() };
  }
}
