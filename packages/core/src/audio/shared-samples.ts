import { Readable } from 'node:stream';

/** Read ahead of the output that is furthest. Enough for a second of anything, so that a voice is not made for nobody. */
const AHEAD_BYTES = 256 * 1024;
/** Of one sound: minutes of speech. An output this far behind the furthest one has stopped listening. */
const KEPT_BYTES = 32 * 1024 * 1024;

/**
 * The samples of one sound for any number of readers, each at its own pace and from the beginning: a speaker may take
 * seconds to come and fetch them. The source goes at the pace of the reader that is furthest.
 */
export class SharedSamples {
  /** With the error of the source, or without once it was read to its end. Never rejects. */
  readonly settled: Promise<Error | undefined>;
  readonly #source: Readable;
  readonly #frameBytes: number;
  readonly #keptBytes: number;
  readonly #readers = new Set<SampleReader>();
  #chunks: Buffer[] = [];
  /** How many chunks, and bytes, were forgotten before the first one kept. */
  #dropped = 0;
  #droppedBytes = 0;
  #size = 0;
  /** A frame cut in two by whoever writes. */
  #rest: Buffer = Buffer.alloc(0);
  #isComplete = false;
  #isClosed = false;

  constructor(source: Readable, { frameBytes, keptBytes = KEPT_BYTES }: { frameBytes: number; keptBytes?: number }) {
    this.#source = source;
    this.#frameBytes = frameBytes;
    this.#keptBytes = keptBytes;
    this.settled = new Promise((resolve) => {
      source.on('data', (chunk: Buffer) => this.#take(chunk));
      source.once('end', () => {
        this.#isComplete = true;
        for (const reader of this.#readers) this.#feed(reader);
        resolve(undefined);
      });
      // Also after the end, where it no longer matters.
      source.on('error', (error) => resolve(error));
      source.once('close', () => resolve(this.#isComplete || this.#isClosed ? undefined : new Error('The sound was cut')));
    });
  }

  /** Bytes in all, once that is known. */
  get length(): number | undefined {
    return this.#isComplete && this.#dropped === 0 ? this.#size : undefined;
  }

  /** `prefix` comes before the samples. */
  open(prefix?: Buffer): Readable {
    const reader = new SampleReader((wanting) => this.#feed(wanting), (closed) => this.#readers.delete(closed), this.#dropped, this.#droppedBytes);
    if (prefix) reader.push(prefix);
    if (this.#isClosed) reader.destroy();
    else this.#readers.add(reader);
    return reader;
  }

  /** Ends the source and every reader. */
  close(): void {
    this.#isClosed = true;
    this.#source.destroy();
    for (const reader of [...this.#readers]) reader.destroy();
    this.#chunks = [];
  }

  #take(chunk: Buffer): void {
    const whole = this.#rest.length > 0 ? Buffer.concat([this.#rest, chunk]) : chunk;
    const length = whole.length - (whole.length % this.#frameBytes);
    this.#rest = whole.subarray(length);
    if (length === 0) return;
    this.#chunks.push(whole.subarray(0, length));
    this.#size += length;
    while (this.#size - this.#droppedBytes > this.#keptBytes && this.#chunks.length > 1) {
      this.#droppedBytes += this.#chunks.shift()!.length;
      this.#dropped += 1;
    }
    for (const reader of [...this.#readers]) this.#feed(reader);
    this.#pace();
  }

  #feed(reader: SampleReader): void {
    if (!reader.isWanting) return;
    if (reader.next < this.#dropped) {
      reader.destroy(new Error('Too far behind'));
      return;
    }
    while (reader.isWanting) {
      const chunk = this.#chunks[reader.next - this.#dropped];
      if (!chunk) break;
      reader.next += 1;
      reader.position += chunk.length;
      reader.isWanting = reader.push(chunk);
    }
    if (this.#isComplete && reader.next === this.#dropped + this.#chunks.length && !reader.isEnded) {
      reader.isEnded = true;
      reader.push(null);
    }
    this.#pace();
  }

  #pace(): void {
    if (this.#isComplete || this.#isClosed) return;
    const furthest = Math.max(0, ...[...this.#readers].map(({ position }) => position));
    if (this.#size - furthest > AHEAD_BYTES) this.#source.pause();
    else if (this.#source.isPaused()) this.#source.resume();
  }
}

class SampleReader extends Readable {
  /** The chunk to give next, counted from the first one of the sound. */
  next: number;
  position: number;
  isWanting = false;
  isEnded = false;
  readonly #ask: (reader: SampleReader) => void;
  readonly #leave: (reader: SampleReader) => void;

  constructor(ask: (reader: SampleReader) => void, leave: (reader: SampleReader) => void, next: number, position: number) {
    super();
    this.#ask = ask;
    this.#leave = leave;
    this.next = next;
    this.position = position;
  }

  override _read(): void {
    this.isWanting = true;
    this.#ask(this);
  }

  override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
    this.#leave(this);
    done(error);
  }
}
