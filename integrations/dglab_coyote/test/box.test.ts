import type { FramePoint, ReportedValues } from '@nexumplus/sdk';
import { FakeBluetooth } from '@nexumplus/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoyoteBox } from '../src/box.ts';
import { toLink } from '../src/generations.ts';
import { addCoyote2, addCoyote3, record } from './fakes.ts';

const SILENT = '0000000000000065';
/** 100 Hz, at full intensity. */
const STEADY = '0a0a0a0a64646464';
const QUIET_FRAME = `b0000000${SILENT}${SILENT}`;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

async function connect(generation: 2 | 3) {
  const bluetooth = new FakeBluetooth();
  const coyote = generation === 3 ? addCoyote3(bluetooth) : addCoyote2(bluetooth);
  const reports: ReportedValues[] = [];
  const errors: unknown[] = [];
  const box = new CoyoteBox({ report: (values) => reports.push(values), onError: (error) => errors.push(error) });
  const connection = await bluetooth.connect(coyote.peripheral.device.id);
  void connection.closed.then(() => box.detach());
  await box.attach(toLink(connection, generation));
  await vi.advanceTimersByTimeAsync(200);
  reports.length = 0;
  return { box, coyote, reports, errors, connection, written: record(coyote) };
}

const set = (box: CoyoteBox, capability: string, value: number | string) => box.receive({ capability, value });
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const points = (values: number[], durationMs: number, hz?: number): FramePoint[] => {
  const withHz: Record<string, number> = hz ? { frequency_a: hz, frequency_b: hz } : {};
  return values.map((value) => ({ value, durationMs, with: withHz }));
};

describe('A Coyote 3.0', () => {
  it('is sent a frame every 100 ms while it outputs, and one that says it no longer does', async () => {
    const { box, written } = await connect(3);
    await wait(500);
    expect(written()).toEqual([]);

    const sent = set(box, 'channel_a', 10);
    await wait(0);
    expect(await sent).toBe('confirmed');
    // The first sequence number was that of the connection.
    expect(written()).toEqual([`b02c0a00${STEADY}${SILENT}`]);
    await wait(1000);
    expect(written().slice(1)).toEqual(Array(10).fill(`b0000000${STEADY}${SILENT}`));

    const off = set(box, 'channel_a', 0);
    await wait(100);
    expect(await off).toBe('confirmed');
    await wait(1000);
    expect(written().slice(11)).toEqual([`b03c0000${SILENT}${SILENT}`]);
  });

  it('gets both strengths in one frame, and one change at a time', async () => {
    const { box, coyote, written } = await connect(3);
    coyote.answers = false;
    const first = Promise.all([set(box, 'channel_a', 10), set(box, 'channel_b', 20)]);
    await wait(50);
    const second = set(box, 'channel_a', 12);
    await wait(400);
    expect(written().map((frame) => frame.slice(0, 8))).toEqual(['b02f0a14', ...Array(4).fill('b0000000')]);
    await wait(150);
    // Nobody answered.
    expect(await first).toEqual(['sent', 'sent']);
    coyote.answers = true;
    await wait(1000);
    expect(await second).toBe('sent');
    expect(written().filter((frame) => !frame.startsWith('b000'))).toHaveLength(2);
  });

  it('uses every sequence number but 0', async () => {
    const { box, written } = await connect(3);
    for (let value = 1; value <= 16; value += 1) {
      const sent = set(box, 'channel_a', value);
      await wait(100);
      await sent;
    }
    const sequences = written().map((frame) => parseInt(frame[2]!, 16)).filter((sequence) => sequence !== 0);
    expect(sequences).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 1, 2]);
  });

  it('follows a waveform and the frequency of the channel', async () => {
    const { box, written } = await connect(3);
    await set(box, 'waveform_b', 'pulse');
    await set(box, 'frequency_b', 10);
    void set(box, 'channel_b', 5);
    await wait(450);
    const channelB = written().map((frame) => frame.slice(24));
    expect(channelB).toEqual([
      ...Array(2).fill('6464646464646464'),
      ...Array(3).fill('6464646400000000'),
    ]);
    await set(box, 'waveform_b', 'none');
    await set(box, 'pulse_b', 30);
    await wait(100);
    expect(written().at(-1)!.slice(24)).toBe('646464641e1e1e1e');
  });

  it('plays the points of a pattern instead of its waveform', async () => {
    const { box, written, reports } = await connect(3);
    void set(box, 'channel_a', 10);
    void set(box, 'channel_b', 10);
    await wait(230);
    const before = written().length;
    for (let frame = 0; frame < 5; frame += 1) {
      await box.play({ capability: 'pulse_a', points: points([0, 30, 60, frame], 25, 50) });
      await wait(1);
      await box.play({ capability: 'pulse_b', points: points([frame, 0, 0, 0], 25) });
      await wait(99);
    }
    const frames = written().slice(before);
    expect(frames).toEqual(
      [0, 1, 2, 3, 4].map((frame) => `b0000000${'14141414'}001e3c0${frame}${'0a0a0a0a'}0${frame}000000`),
    );

    await box.receive({ capability: 'pulse_a', value: 4 });
    await wait(200);
    expect(written().at(-1)!.slice(8, 24)).toBe(STEADY);
    // It is the waveform that plays, not the last value of the pattern.
    expect(reports).toContainEqual({ capabilities: { pulse_a: 0 } });
  });

  it('is silent when the frames of a pattern do not come', async () => {
    const { box, written } = await connect(3);
    void set(box, 'channel_a', 10);
    await wait(50);
    await box.play({ capability: 'pulse_a', points: points([50, 50, 50, 50], 25) });
    await wait(600);
    const frames = written();
    expect(frames.filter((frame) => frame.includes('32323232'))).toHaveLength(1);
    expect(frames.at(-1)).toBe(QUIET_FRAME);
  });

  it('is never sent late frames in a burst', async () => {
    const { box, coyote, written } = await connect(3);
    void set(box, 'channel_a', 10);
    await wait(100);
    const before = written().length;
    const answer = coyote.peripheral.onWrite;
    let free = () => {};
    coyote.peripheral.onWrite = () => new Promise<void>((resolve) => (free = resolve));
    await wait(550);
    expect(written().length - before).toBe(1);
    coyote.peripheral.onWrite = answer;
    free();
    await wait(200);
    expect(written().length - before).toBe(3);
  });

  it('stops at once, and asks again until it is answered', async () => {
    const { box, coyote, written } = await connect(3);
    void set(box, 'channel_a', 50);
    void set(box, 'channel_b', 50);
    await wait(130);
    const before = written().length;
    const waiting = set(box, 'channel_a', 60).catch((error: Error) => error);
    coyote.answers = false;
    const stopped = box.stop();
    expect(written().slice(before)).toEqual([`b03f0000${SILENT}${SILENT}`]);
    expect(await waiting).toBeInstanceOf(Error);
    await wait(250);
    coyote.answers = true;
    await wait(100);
    expect(await stopped).toBe('confirmed');
    await wait(1000);
    expect(written().slice(before)).toEqual([`b03f0000${SILENT}${SILENT}`, `b04f0000${SILENT}${SILENT}`]);
  });

  it('says so when a stop is not answered', async () => {
    const { box, coyote } = await connect(3);
    coyote.answers = false;
    const stopped = box.stop();
    await wait(1000);
    expect(await stopped).toBe('sent');
  });

  it('follows its wheel, but not after a stop', async () => {
    const { box, coyote, reports, written } = await connect(3);
    void set(box, 'channel_a', 10);
    await wait(150);
    coyote.turnWheel('a', 11);
    await wait(10);
    expect(reports).toEqual([{ capabilities: { channel_a: 11 } }]);

    await box.stop();
    const before = written().length;
    coyote.turnWheel('a', 30);
    await wait(300);
    expect(coyote.strengths.a).toBe(0);
    expect(written().slice(before)).toEqual([`b04c0000${SILENT}${SILENT}`]);
    expect(reports.at(-1)).toEqual({ capabilities: { channel_a: 0 } });
  });

  it('refuses by itself what is above a changed ceiling', async () => {
    const { box, coyote, written } = await connect(3);
    void set(box, 'channel_a', 80);
    await wait(150);
    const before = written().length;
    await box.setCeilings({ a: 40, b: 60 });
    expect(written()[before]).toBe('bf283ca0a00000');
    await wait(200);
    expect(coyote.strengths.a).toBe(40);
    void set(box, 'channel_a', 90);
    await wait(200);
    expect(coyote.strengths.a).toBe(40);
  });

  it('closes a link that no longer takes anything', async () => {
    const { box, coyote, errors, connection } = await connect(3);
    void set(box, 'channel_a', 10);
    await wait(50);
    coyote.peripheral.onWrite = () => {
      throw new Error('no answer');
    };
    await wait(400);
    expect(errors).toHaveLength(3);
    await connection.closed;
  });
});

describe('A Coyote 2.0', () => {
  it('is sent strengths and one pulse for 100 ms', async () => {
    const { box, coyote, written } = await connect(2);
    const sent = set(box, 'channel_a', 10);
    await wait(0);
    expect(await sent).toBe('confirmed');
    // Channel A: 100 << 11. Its pulse is 1 ms on, 9 ms off, 20 times 5 µs wide.
    expect(written()).toEqual(['1504 002003', '1506 21010a', '1505 210100']);
    await wait(200);
    expect(written().slice(3)).toEqual(['1506 21010a', '1506 21010a']);

    const both = set(box, 'channel_b', 20);
    await wait(100);
    expect(await both).toBe('confirmed');
    expect(coyote.strengths).toEqual({ a: 10, b: 20 });
    expect(written().slice(5)).toEqual(['1504 c82003', '1506 21010a', '1505 21010a']);

    const before = written().length;
    expect(await box.stop()).toBe('confirmed');
    await wait(500);
    expect(written().slice(before)).toEqual(['1504 000000', '1506 210100', '1505 210100']);
  });

  it('plays a pattern of one point for 100 ms', async () => {
    const { box, written } = await connect(2);
    void set(box, 'channel_a', 10);
    await wait(50);
    for (const value of [50, 100]) {
      await box.play({ capability: 'pulse_a', points: points([value], 100, 10) });
      await wait(100);
    }
    // 4 ms on, 96 ms off, then the width.
    expect(written().slice(-2)).toEqual(['1506 040c05', '1506 040c0a']);
  });

  it('is held under a changed ceiling by the integration alone', async () => {
    const { box, coyote } = await connect(2);
    void set(box, 'channel_b', 80);
    await wait(150);
    await box.setCeilings({ a: 200, b: 30 });
    await wait(200);
    coyote.turnWheel('b', 50);
    await wait(200);
    expect(coyote.strengths.b).toBe(30);
  });
});
