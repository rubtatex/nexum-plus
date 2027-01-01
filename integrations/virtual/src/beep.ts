import type { AudioFormat, Sound } from '@nexumplus/sdk';
import { Readable } from 'node:stream';

const FORMAT: AudioFormat = { encoding: 's16le', sampleRate: 16_000, channels: 1 };
const PITCH_HZ = 660;
const LOUDNESS = 0.3 * 0x7fff;
/** At both ends: a tone cut short clicks. */
const FADE_MS = 10;

export function beep(durationMs = 500): Sound {
  const { sampleRate } = FORMAT;
  const count = Math.round((sampleRate * durationMs) / 1_000);
  const fade = (sampleRate * FADE_MS) / 1_000;
  const samples = Buffer.alloc(count * 2);
  for (let at = 0; at < count; at += 1) {
    const envelope = Math.min(1, at / fade, (count - at) / fade);
    samples.writeInt16LE(Math.round(Math.sin((2 * Math.PI * PITCH_HZ * at) / sampleRate) * LOUDNESS * envelope), at * 2);
  }
  return { format: FORMAT, samples: Readable.from([samples], { objectMode: false }) };
}
