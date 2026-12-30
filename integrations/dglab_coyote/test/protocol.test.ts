import { describe, expect, it } from 'vitest';
import * as v2 from '../src/coyote-v2.ts';
import * as v3 from '../src/coyote-v3.ts';
import { parseBattery, toPeriod, type Pulse } from '../src/link.ts';
import { sampleWaveform, WAVEFORMS } from '../src/waveforms.ts';

const hex = (data: Uint8Array) => Buffer.from(data).toString('hex');
/** From milliseconds, as the documentation writes them. */
const pulses = (periods: number[], intensities: number[]): Pulse[] =>
  periods.map((period, index) => ({ hz: 1000 / period, intensity: intensities[index]! }));

describe('The bytes of the Coyote 3.0', () => {
  it('match the examples of the documentation', () => {
    const b = undefined;
    expect(hex(v3.encodeFrame(0, {}, { a: pulses([10, 10, 10, 10], [0, 10, 20, 30]), b }))).toBe(
      'b00000000a0a0a0a000a141e0000000000000065',
    );
    const last = pulses([40, 60, 80, 100], [100, 90, 90, 90]);
    expect(hex(v3.encodeFrame(1, { a: { mode: 'raise', value: 10 } }, { a: last, b }))).toBe(
      'b0140a00283c5064645a5a5a0000000000000065',
    );
    expect(hex(v3.encodeFrame(0, { a: { mode: 'raise', value: 5 } }, { a: undefined, b })).slice(0, 8)).toBe('b0040500');
    const both = { a: pulses([15, 15, 15, 15], [40, 50, 60, 70]), b: pulses([10, 10, 10, 10], [10, 10, 10, 10]) };
    expect(hex(v3.encodeFrame(0, {}, both))).toBe('b00000000f0f0f0f28323c460a0a0a0a0a0a0a0a');
  });

  it('say how each strength is meant', () => {
    const none = { a: undefined, b: undefined };
    const head = (sequence: number, changes: Parameters<typeof v3.encodeFrame>[1]) =>
      hex(v3.encodeFrame(sequence, changes, none)).slice(0, 8);
    expect(head(15, { a: { mode: 'set', value: 200 }, b: { mode: 'set', value: 7 } })).toBe('b0ffc807');
    expect(head(2, { a: { mode: 'lower', value: 3 } })).toBe('b0280300');
    expect(head(3, { b: { mode: 'raise', value: 4 } })).toBe('b0310004');
    // Above 200, the device would understand 0.
    expect(head(1, { b: { mode: 'set', value: 250 } })).toBe('b01300c8');
    expect(hex(v3.encodeFrame(0, {}, none))).toBe('b0000000' + '0000000000000065'.repeat(2));
  });

  it('convert periods as documented', () => {
    const table = [[10, 10], [100, 100], [101, 100], [110, 102], [150, 110], [600, 200], [601, 200], [680, 208], [750, 215], [1000, 240]];
    for (const [period, sent] of table) expect(v3.encodePeriod(period!)).toBe(sent);
    expect([v3.encodePeriod(1), v3.encodePeriod(5000)]).toEqual([10, 240]);
    expect([toPeriod(100), toPeriod(1), toPeriod(500), toPeriod(0)]).toEqual([10, 1000, 10, 1000]);
  });

  it('keep intensities within range', () => {
    const out = [-5, 100.4, 100, 180].map((intensity) => ({ intensity, hz: 100 }));
    expect(hex(v3.encodeFrame(0, {}, { a: out, b: undefined })).slice(16, 24)).toBe('00646464');
  });

  it('set the soft limits', () => {
    expect(hex(v3.encodeCeilings({ a: 150, b: 30 }))).toBe('bf961ea0a00000');
  });

  it('are read', () => {
    expect(v3.parseStrengths(Uint8Array.of(0xb1, 5, 10, 20))).toEqual({ sequence: 5, strengths: { a: 10, b: 20 } });
    expect(v3.parseStrengths(Uint8Array.of(0xbe, 5, 10, 20))).toBeUndefined();
    expect(v3.parseStrengths(Uint8Array.of(0xb1, 5))).toBeUndefined();
    expect(parseBattery(Uint8Array.of(42))).toBe(42);
    expect(() => parseBattery(new Uint8Array())).toThrow();
  });
});

describe('The bytes of the Coyote 2.0', () => {
  it('hold both strengths', () => {
    expect(hex(v2.encodeStrengths({ a: 10, b: 20 }))).toBe('c82003');
    expect(v2.parseStrengths(Uint8Array.of(0xc8, 0x20, 0x03))).toEqual({ a: 10, b: 20 });
    expect(v2.parseStrengths(v2.encodeStrengths({ a: 200, b: 200 }))).toEqual({ a: 200, b: 200 });
    expect(v2.parseStrengths(v2.encodeStrengths({ a: 999, b: -1 }))).toEqual({ a: 200, b: 0 });
  });

  it('hold a pulse', () => {
    const read = (pulse: Pulse | undefined) => {
      const bits = Buffer.from(v2.encodePulse(pulse)).readUIntLE(0, 3);
      return [bits & 0x1f, (bits >> 5) & 0x3ff, bits >> 15];
    };
    expect(read({ hz: 100, intensity: 100 })).toEqual([1, 9, 20]);
    expect(hex(v2.encodePulse({ hz: 100, intensity: 100 }))).toBe('21010a');
    expect(read({ hz: 10, intensity: 50 })).toEqual([4, 96, 10]);
    expect(read({ hz: 1, intensity: 5 })).toEqual([15, 985, 1]);
    // Wider than 20 stings.
    expect(read({ hz: 100, intensity: 500 })).toEqual([1, 9, 20]);
    expect(read(undefined)).toEqual([1, 9, 0]);
  });
});

describe('The waveforms', () => {
  it('stay within range, and differ', () => {
    const shapes = WAVEFORMS.map(({ value, segments }) => {
      expect(segments.every(({ durationMs }) => durationMs % 100 === 0), value).toBe(true);
      const samples = Array.from({ length: 400 }, (_, index) => sampleWaveform(value, index * 25, 50)!);
      for (const { intensity, hz } of samples) {
        expect(intensity).toBeGreaterThanOrEqual(0);
        expect(intensity).toBeLessThanOrEqual(100);
        expect(hz).toBeGreaterThanOrEqual(1);
        expect(hz).toBeLessThanOrEqual(100);
      }
      expect(Math.max(...samples.map(({ intensity }) => intensity)), value).toBeGreaterThan(95);
      return JSON.stringify(samples);
    });
    expect(new Set(shapes).size).toBe(WAVEFORMS.length);
  });

  it('follow their data', () => {
    expect(sampleWaveform('wave', 500, 80)).toEqual({ intensity: 50, hz: 80 });
    expect(sampleWaveform('wave', 2500, 80)).toEqual({ intensity: 50, hz: 80 });
    expect(sampleWaveform('sweep', 1000, 80)).toEqual({ intensity: 100, hz: 55 });
    expect(sampleWaveform('none', 0, 80)).toBeUndefined();
  });
});
