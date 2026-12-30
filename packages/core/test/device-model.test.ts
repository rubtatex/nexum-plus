import type { Capability, CapabilityValue, Delivery } from '@nexumplus/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { needsDriverStop, parseDescriptor } from '../src/devices/descriptor.ts';
import { firstFreeId, toDeviceId } from '../src/devices/ids.ts';
import { DeliveryTimeout, Output } from '../src/devices/output.ts';
import { applyCeiling, requireDuration, requireValue, riseTowards, snap } from '../src/devices/values.ts';
import { LEVEL } from './fake-integration.ts';

type Numeric = Capability & { kind: 'level' };
const ROTATION: Numeric = { ...LEVEL, role: 'rotation', sensitivity: 'low', min: -100, limits: {} };

describe('device ids', () => {
  it('are readable, whatever the name', () => {
    expect(toDeviceId('Coyote — Living Room')).toBe('coyote_living_room');
    expect(toDeviceId('  Boîte n°2 ! ')).toBe('boite_n_2');
    expect(toDeviceId('郊狼')).toBe('device');
    expect(toDeviceId('x'.repeat(200))).toHaveLength(48);
  });

  it('get a number when taken', () => {
    const taken = new Set(['box', 'box_2']);
    expect(firstFreeId('box', (id) => !taken.has(id))).toBe('box_3');
    expect(firstFreeId('new', (id) => !taken.has(id))).toBe('new');
  });
});

describe('device descriptions', () => {
  const parse = (capability: object) => () =>
    parseDescriptor({ key: 'k', name: 'Box', capabilities: [capability] });
  const toggle = { key: 't', name: 'T', kind: 'toggle', role: 'lock', sensitivity: 'critical', safeValue: false };

  it('must state limits and the behaviour without a link from sensitivity high', () => {
    expect(parse(LEVEL)).not.toThrow();
    expect(parse({ ...LEVEL, limits: undefined })).toThrow('limits are mandatory');
    expect(parse({ ...LEVEL, limits: { maxRise: 5 } })).toThrow('limits.max is mandatory');
    expect(parse({ ...LEVEL, linkLoss: undefined })).toThrow('linkLoss is mandatory');
    expect(parse({ ...LEVEL, sensitivity: 'low', limits: undefined, linkLoss: undefined })).not.toThrow();
    expect(parse({ ...toggle, limits: {}, linkLoss: 'keeps' })).toThrow('maxActiveMs is mandatory');
    expect(parse({ ...toggle, limits: { maxActiveMs: null }, linkLoss: 'keeps' })).not.toThrow();
  });

  it('must be consistent', () => {
    expect(parse({ ...LEVEL, min: 100 })).toThrow('min must be lower than max');
    expect(parse({ ...LEVEL, safeValue: 101 })).toThrow('safeValue is out of range');
    expect(parse({ ...LEVEL, limits: { max: 120 } })).toThrow('above max');
    expect(parse({ ...LEVEL, limits: { max: 5 }, safeValue: 10 })).toThrow('below the safe');
    expect(parse({ ...LEVEL, initialLimit: { max: 80, maxRise: 5 } })).not.toThrow();
    expect(parse({ ...LEVEL, initialLimit: { max: 81 } })).toThrow('initialLimit.max is above');
    expect(parse({ ...LEVEL, initialLimit: { max: 5 }, safeValue: 10 })).toThrow('initialLimit.max is below');
    expect(parse({ ...LEVEL, limits: { max: 80, maxRise: 5 }, initialLimit: { maxRise: 6 } })).toThrow('maxRise is above');
    expect(parse({ ...LEVEL, kind: 'number', initialLimit: { maxRise: 6 } })).toThrow('only apply to a level');
    expect(parse({ ...toggle, limits: { maxActiveMs: null }, linkLoss: 'keeps', initialLimit: { max: 1 } })).toThrow(
      'only apply to numbers',
    );
    expect(parse({ ...LEVEL, role: 'tickling' })).toThrow('Invalid device description');
    expect(parse({ ...LEVEL, key: 'Not a key' })).toThrow('Invalid device description');
    expect(parse({ ...LEVEL, surprise: true })).toThrow('Invalid device description');
    expect(parse({ ...LEVEL, when: { capability: 'mode', in: ['a'] } })).toThrow('not a choice');
    expect(() => parseDescriptor({ key: 'k', name: 'Box', capabilities: [LEVEL, LEVEL] })).toThrow('Duplicate');
  });

  it('need a driver that stops when a sensitive capability has no safe value', () => {
    const position = {
      ...LEVEL,
      kind: 'position',
      duration: { min: 0, max: 100, default: 50 },
      safeValue: null,
    };
    expect(needsDriverStop(parseDescriptor({ key: 'k', name: 'n', capabilities: [position] }))?.key).toBe('level');
    expect(needsDriverStop(parseDescriptor({ key: 'k', name: 'n', capabilities: [LEVEL] }))).toBeUndefined();
  });
});

describe('values', () => {
  it('are checked against the kind and the range', () => {
    const code = (work: () => unknown) => {
      try {
        work();
        return 'accepted';
      } catch (error) {
        return (error as { code: string }).code;
      }
    };
    expect(requireValue(LEVEL, 12.4)).toBe(12);
    expect(code(() => requireValue(LEVEL, '12'))).toBe('invalid_value');
    expect(code(() => requireValue(LEVEL, null))).toBe('invalid_value');
    expect(code(() => requireValue(LEVEL, 101))).toBe('value_out_of_range');
    expect(code(() => requireValue(LEVEL, -1))).toBe('value_out_of_range');
    expect(code(() => requireDuration(LEVEL, 100))).toBe('invalid_value');
  });

  it('fall on a step without rounding noise', () => {
    const tenths: Numeric = { ...LEVEL, max: 1, step: 0.1 };
    expect(snap(tenths, 0.3, 'towards rest')).toBe(0.3);
    expect(snap(tenths, 0.39, 'towards rest')).toBe(0.3);
    expect(snap(tenths, 0.37)).toBe(0.4);
    expect(snap(ROTATION, -10.5, 'towards rest')).toBe(-10);
  });

  it('are held by a ceiling, in both directions when signed', () => {
    expect(applyCeiling(LEVEL, 90, 50)).toBe(50);
    expect(applyCeiling(LEVEL, 40, 50)).toBe(40);
    expect(applyCeiling(ROTATION, -90, 50)).toBe(-50);
    expect(applyCeiling({ ...LEVEL, step: 20 }, 90, 50)).toBe(40);
  });

  it('rise slowly but fall at once', () => {
    expect(riseTowards(LEVEL, 10, 50, 5)).toBe(15);
    expect(riseTowards(LEVEL, 48, 50, 5)).toBe(50);
    expect(riseTowards(LEVEL, 50, 10, 5)).toBe(10);
    expect(riseTowards(ROTATION, -10, -50, 5)).toBe(-15);
    expect(riseTowards(ROTATION, 40, -50, 5)).toBe(-5);
  });
});

describe('Output', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function create({ capability = LEVEL, minIntervalMs = 100, maxRise }: Partial<{ capability: Capability; minIntervalMs: number; maxRise: number }> = {}) {
    const sent: CapabilityValue[] = [];
    const behaviour = {
      limit: (value: CapabilityValue) => value,
      send: async (): Promise<Delivery> => 'confirmed',
    };
    const onError = vi.fn();
    const durations: (number | undefined)[] = [];
    const output = new Output({
      capability,
      minIntervalMs,
      send: (value, durationMs) => {
        durations.push(durationMs);
        sent.push(value);
        return behaviour.send();
      },
      limit: (value) => behaviour.limit(value),
      maxRise: () => maxRise,
      alignStart: (earliestAt) => earliestAt,
      onPlaying: () => {},
      onValue: () => {},
      onError,
    });
    output.setCurrent(0);
    return { output, sent, durations, behaviour, onError };
  }

  it('never moves at full speed by itself', async () => {
    const duration = { min: 100, max: 5_000, default: 800 };
    const { output, durations } = create({ capability: { ...LEVEL, kind: 'position', duration } as Capability });
    output.impose(10);
    await vi.advanceTimersByTimeAsync(0);
    void output.submit(50, 200);
    await vi.advanceTimersByTimeAsync(200);
    expect(durations).toEqual([800, 200]);
  });

  it('sends the latest value only, at the pace of the device', async () => {
    const { output, sent } = create();
    const outcomes = [1, 2, 3, 4, 5].map((value) => output.submit(value));
    await vi.advanceTimersByTimeAsync(99);
    expect(sent).toEqual([1]);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual([1, 5]);
    expect(await Promise.all(outcomes)).toEqual(['confirmed', 'superseded', 'superseded', 'superseded', 'confirmed']);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sent).toEqual([1, 5]);
  });

  it('waits for the previous command even when it is slower than the interval', async () => {
    const { output, sent, behaviour } = create({ minIntervalMs: 10 });
    behaviour.send = () => new Promise((resolve) => setTimeout(() => resolve('sent'), 300));
    void output.submit(1);
    for (let value = 2; value < 20; value += 1) {
      void output.submit(value);
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(sent).toEqual([1]);
    await vi.advanceTimersByTimeAsync(300);
    expect(sent).toEqual([1, 19]);
  });

  it('rises no faster than allowed, even when the command is repeated, and falls at once', async () => {
    const { output, sent } = create({ minIntervalMs: 0, maxRise: 20 });
    const rising = output.submit(50);
    await vi.advanceTimersByTimeAsync(150);
    expect(await rising).toBe('ramping');
    for (let elapsed = 150; elapsed < 1_000; elapsed += 50) {
      void output.submit(50);
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(output.current).toBeGreaterThanOrEqual(16);
    expect(output.current).toBeLessThanOrEqual(20);
    const steps = sent.map((value, index) => Number(value) - Number(sent[index - 1] ?? 0));
    expect(Math.max(...steps)).toBeLessThanOrEqual(3);

    const lowered = output.submit(5);
    await vi.advanceTimersByTimeAsync(100);
    expect(await lowered).toBe('confirmed');
    expect(output.current).toBe(5);

    void output.submit(50);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(output.current).toBe(50);
  });

  it('does not jump after a slow answer during a rise', async () => {
    const { output, behaviour } = create({ minIntervalMs: 0, maxRise: 10 });
    void output.submit(100);
    await vi.advanceTimersByTimeAsync(500);
    const before = Number(output.current);
    behaviour.send = () => new Promise((resolve) => setTimeout(() => resolve('sent'), 4_000));
    await vi.advanceTimersByTimeAsync(4_200);
    behaviour.send = async () => 'sent';
    await vi.advanceTimersByTimeAsync(4_000);
    expect(Number(output.current) - before).toBeLessThan(50);
  });

  it('lowers the present value when its limit becomes stricter, even one still on its way', async () => {
    const { output, sent, behaviour } = create({ minIntervalMs: 0 });
    behaviour.send = () => new Promise((resolve) => setTimeout(() => resolve('confirmed'), 50));
    void output.submit(80);
    await vi.advanceTimersByTimeAsync(10);
    behaviour.limit = (value) => Math.min(Number(value), 30);
    output.applyLimits();
    await vi.advanceTimersByTimeAsync(200);
    expect(sent).toEqual([80, 30]);
    expect(output.current).toBe(30);
  });

  it('goes back to the safe value after too long, whatever a client keeps sending', async () => {
    const { output, sent } = create({
      capability: { ...LEVEL, limits: { max: 80, maxActiveMs: 1_000 } },
      minIntervalMs: 300,
    });
    let refused = 0;
    for (let elapsed = 0; elapsed <= 1_300; elapsed += 20) {
      output.submit(40 + (elapsed % 10)).catch(() => (refused += 1));
      await vi.advanceTimersByTimeAsync(20);
    }
    expect(refused).toBeGreaterThan(0);
    expect(sent).toContain(0);
  });

  it('no longer knows the value when the device does not answer, and keeps it when nothing was sent', async () => {
    const { output, behaviour } = create({ minIntervalMs: 0 });
    behaviour.send = () => Promise.reject(new Error('cable'));
    await expect(output.submit(10)).rejects.toThrow('cable');
    expect(output.current).toBe(0);
    behaviour.send = () => Promise.reject(new DeliveryTimeout());
    await expect(output.submit(10)).rejects.toThrow('did not answer');
    expect(output.current).toBeNull();
  });

  it('believes what the device said while a value was on its way', async () => {
    const { output, behaviour } = create({ minIntervalMs: 0 });
    behaviour.send = async () => {
      output.setCurrent(22);
      return 'confirmed';
    };
    expect(await output.submit(25)).toBe('confirmed');
    expect(output.current).toBe(22);
  });

  it('rises at the same pace when the device repeats what it has', async () => {
    const { output, behaviour } = create({ minIntervalMs: 0, maxRise: 5 });
    behaviour.send = async () => {
      output.setCurrent(Number(output.current) + 1);
      return 'confirmed';
    };
    void output.submit(80);
    for (let elapsed = 0; elapsed < 2_000; elapsed += 50) {
      output.setCurrent(output.current);
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(output.current).toBeGreaterThanOrEqual(8);
    expect(output.current).toBeLessThanOrEqual(10);
  });

  it('forgets a rise when the device put itself back, even while a step is on its way', async () => {
    const { output, sent, behaviour } = create({ minIntervalMs: 0, maxRise: 50 });
    behaviour.send = () => new Promise((resolve) => setTimeout(() => resolve('confirmed'), 60));
    void output.submit(80);
    await vi.advanceTimersByTimeAsync(400);
    await vi.waitFor(() => expect(output.isSending).toBe(true), { interval: 5 });
    const count = sent.length;
    output.override(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(output.current).toBe(0);
    expect(sent).toHaveLength(count);
    void output.submit(10);
    await vi.advanceTimersByTimeAsync(130);
    // From where it is, not from where it was.
    expect(sent.at(-1)).toBeLessThanOrEqual(5);
  });

  it('still lowers when the device put itself somewhere above what was asked', async () => {
    const { output, sent } = create({ minIntervalMs: 200 });
    void output.submit(60);
    const lowered = output.submit(10);
    output.override(30);
    await vi.advanceTimersByTimeAsync(300);
    expect(await lowered).toBe('confirmed');
    expect(sent).toEqual([60, 10]);
  });

  it('says that a rise was refused when it could not begin', async () => {
    const { output, behaviour } = create({ minIntervalMs: 0, maxRise: 20 });
    behaviour.send = () => Promise.reject(new Error('not now'));
    const refused = expect(output.submit(50)).rejects.toThrow('not now');
    await vi.advanceTimersByTimeAsync(1_000);
    await refused;
    expect(output.current).toBe(0);
  });

  it('answers a rise too slow to have a first step soon', async () => {
    const { output, sent } = create({ minIntervalMs: 0, maxRise: 0.1 });
    const rising = output.submit(50);
    await vi.advanceTimersByTimeAsync(2_200);
    expect(await rising).toBe('ramping');
    expect(sent).toEqual([]);
  });

  it('forgets everything when reset, and ignores answers that come too late', async () => {
    const { output, sent, behaviour } = create({ minIntervalMs: 0 });
    behaviour.send = () => new Promise((resolve) => setTimeout(() => resolve('confirmed'), 50));
    const results = Promise.allSettled([output.submit(80), output.submit(90)]);
    output.reset(new Error('stopped'));
    output.setCurrent(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await results).map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    expect(sent).toEqual([80]);
    expect(output.current).toBe(0);
  });
});
