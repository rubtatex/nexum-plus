import { Readable } from 'node:stream';
import type { AudioFormat, Sound } from '@nexumplus/sdk';

const FORMAT: AudioFormat = { encoding: 's16le', sampleRate: 48_000, channels: 1 };
const DURATION_S = 0.6;
const PITCH_HZ = 440;
const LOUDNESS = 0.3 * 0x7fff;
/** At both ends: a tone cut short clicks. */
const FADE_S = 0.02;

/** What someone hears to know where sounds are played. */
export function createTestTone(): Sound {
  const { sampleRate } = FORMAT;
  const count = DURATION_S * sampleRate;
  const samples = Buffer.alloc(count * 2);
  for (let at = 0; at < count; at += 1) {
    const envelope = Math.min(1, at / (FADE_S * sampleRate), (count - at) / (FADE_S * sampleRate));
    samples.writeInt16LE(Math.round(Math.sin((2 * Math.PI * PITCH_HZ * at) / sampleRate) * LOUDNESS * envelope), at * 2);
  }
  return { format: FORMAT, samples: Readable.from([samples], { objectMode: false }) };
}
