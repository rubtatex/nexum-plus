import type { AudioFormat } from '@nexumplus/sdk';
import { Transform, type TransformCallback } from 'node:stream';

const PCM = 1;
/** The kind of samples is then told further in the same part. */
const EXTENSIBLE = 0xfffe;
const MAX_HEADER_BYTES = 64 * 1024;

/**
 * Reads a WAV file as it comes: gives its samples, and its format as soon as the header has said it. A program that writes to a
 * pipe does not know the length in advance: it announces more than there is, or nothing.
 */
export class WavReader extends Transform {
  /** Rejects when it is no WAV, or one of another kind than samples of 16 bits. */
  readonly format: Promise<AudioFormat>;
  #settle!: { resolve: (format: AudioFormat) => void; reject: (error: Error) => void };
  #header: Buffer = Buffer.alloc(0);
  #found: AudioFormat | undefined;
  /** Bytes of samples still to come. Undefined while in the header. */
  #left: number | undefined;

  constructor() {
    super();
    this.format = new Promise((resolve, reject) => (this.#settle = { resolve, reject }));
    this.format.catch(() => {});
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    try {
      this.#read(chunk);
      done();
    } catch (error) {
      done(error as Error);
    }
  }

  override _flush(done: TransformCallback): void {
    done(this.#left === undefined ? new Error('It wrote no sound') : null);
  }

  override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
    this.#settle.reject(error ?? new Error('It wrote no sound'));
    done(error);
  }

  #read(chunk: Buffer): void {
    if (this.#left === undefined) {
      this.#header = Buffer.concat([this.#header, chunk]);
      const rest = this.#readHeader();
      if (!rest) {
        if (this.#header.length > MAX_HEADER_BYTES) throw new Error('Its WAV header does not end');
        return;
      }
      chunk = rest;
    }
    // After the samples, other parts may follow.
    const samples = chunk.subarray(0, this.#left);
    this.#left = this.#left! - samples.length;
    if (samples.length > 0) this.push(samples);
  }

  /** What follows the header, once it is whole. */
  #readHeader(): Buffer | undefined {
    const header = this.#header;
    if (header.length < 12) return undefined;
    if (header.toString('latin1', 0, 4) !== 'RIFF' || header.toString('latin1', 8, 12) !== 'WAVE') throw new Error('It did not write a WAV file');
    let at = 12;
    while (header.length >= at + 8) {
      const part = header.toString('latin1', at, at + 4);
      const size = header.readUInt32LE(at + 4);
      const start = at + 8;
      if (part === 'data') {
        if (!this.#found) throw new Error('Its WAV header does not describe the sound');
        this.#settle.resolve(this.#found);
        this.#left = size === 0 || size >= 0x7fff_0000 ? Infinity : size;
        return header.subarray(start);
      }
      if (header.length < start + size) return undefined;
      if (part === 'fmt ') this.#found = readFormat(header.subarray(start, start + size));
      // Parts start on an even byte.
      at = start + size + (size % 2);
    }
    return undefined;
  }
}

function readFormat(part: Buffer): AudioFormat {
  if (part.length < 16) throw new Error('Its WAV header is cut');
  const isExtended = part.readUInt16LE(0) === EXTENSIBLE && part.length >= 26;
  const kind = isExtended ? part.readUInt16LE(24) : part.readUInt16LE(0);
  const bits = part.readUInt16LE(14);
  if (kind !== PCM || bits !== 16) throw new Error(`Its samples are not of 16 bits (kind ${kind}, ${bits} bits)`);
  return { encoding: 's16le', channels: part.readUInt16LE(2), sampleRate: part.readUInt32LE(4) };
}
