import type { Capability, DriverCommand, PatternFrame } from '@nexumplus/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pattern } from '../src/devices/pattern.ts';
import type { AcceptedCommand } from '../src/devices/commands.ts';
import { startTestCore } from '../src/testing.ts';
import { deferred, FakeBox, FIXTURES, LEVEL, startWithBoxes, useBoxes } from './fake-integration.ts';
import { browser, signInAs } from './helpers.ts';

/** Fed like a Coyote 3: every 100 ms, four slices with a pulse intensity and a pulse frequency. */
const PULSES: Capability & { kind: 'level' } = {
  ...LEVEL,
  key: 'pulses',
  name: 'Pulses',
  pattern: { stepMs: 25, pointsPerFrame: 4, with: ['frequency'] },
};
const FREQUENCY: Capability = {
  key: 'frequency',
  name: 'Frequency',
  kind: 'number',
  role: 'frequency',
  sensitivity: 'low',
  min: 10,
  max: 240,
  step: 1,
  safeValue: null,
};
const STROKE: Capability & { kind: 'position' } = {
  key: 'stroke',
  name: 'Stroke',
  kind: 'position',
  role: 'stroke',
  sensitivity: 'low',
  min: 0,
  max: 100,
  step: 1,
  duration: { min: 100, max: 5_000, default: 500 },
  safeValue: null,
};

const values = (points: [number, number][]) => points.map(([atMs, value]) => ({ atMs, value }));

describe('A pattern', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] }));
  afterEach(() => void vi.useRealTimers());

  async function start(capabilities: Capability[]) {
    const box = new FakeBox({ capabilities });
    const frames: { at: number; frame: PatternFrame }[] = [];
    const commands: { at: number; command: DriverCommand }[] = [];
    box.answer = async (command) => {
      commands.push({ at: performance.now() - startedAt, command });
      return 'confirmed';
    };
    box.play = async (frame) => {
      frames.push({ at: performance.now() - startedAt, frame });
      return 'sent';
    };
    useBoxes(box);
    const core = await startTestCore({ integrationsPath: FIXTURES });
    await core.configure('fake');
    box.handle.setAvailable({ capabilities: Object.fromEntries(capabilities.map(({ key, kind }) => [key, kind === 'number' ? 50 : 0])) });
    let startedAt = performance.now();
    const play = (capability: string, pattern: Pattern) => {
      startedAt = performance.now();
      return core.play('fake_box', capability, pattern);
    };
    return { core, box, frames, commands, play, state: () => core.state('fake_box'), end: core.close };
  }

  it('is given in frames to a device that wants them, with what goes along', async () => {
    const { frames, commands, play, state, end } = await start([PULSES, FREQUENCY]);
    const points = [
      { atMs: 0, value: 0, with: { frequency: 10 } },
      { atMs: 200, value: 40, with: { frequency: 210 } },
    ];
    expect(await play('pulses', { points })).toEqual({
      device: 'fake_box',
      capability: 'pulses',
      limited: false,
      limitedBy: null,
      durationMs: 200,
      loop: false,
      delivery: 'sent',
    });
    expect(state()).toMatchObject({ 'pattern.pulses': 'once' });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(frames.map(({ at }) => at)).toEqual([0, 100]);
    expect(frames[0]!.frame).toEqual({
      capability: 'pulses',
      points: [
        { value: 0, durationMs: 25, with: { frequency: 10 } },
        { value: 5, durationMs: 25, with: { frequency: 35 } },
        { value: 10, durationMs: 25, with: { frequency: 60 } },
        { value: 15, durationMs: 25, with: { frequency: 85 } },
      ],
    });
    // Then it is told what to hold, and nothing runs any more.
    expect(commands).toEqual([{ at: 200, command: { capability: 'pulses', value: 40 } }]);
    expect(state()).toMatchObject({ 'capability.pulses': 40 });
    expect(state()).not.toHaveProperty('pattern.pulses');
    await end();
  });

  it('completes frames with the present value of what it leaves alone', async () => {
    const { frames, play, end } = await start([PULSES, FREQUENCY]);
    await play('pulses', { points: values([[0, 10]]), durationMs: 100, interpolation: 'step' });
    expect(frames[0]!.frame.points[0]).toEqual({ value: 10, durationMs: 25, with: { frequency: 50 } });
    await end();
  });

  it('repeats steps for ever without drifting, even when the device is slow', async () => {
    const { box, frames, play, end } = await start([PULSES, FREQUENCY]);
    const { play: record } = box;
    box.play = async (frame) => {
      const delivery = await record!(frame);
      // Longer than a frame, once.
      await new Promise((resolve) => setTimeout(resolve, frames.length === 3 ? 130 : 30));
      return delivery;
    };
    const points = values([[0, 0], [25, 10], [50, 20], [75, 30]]);
    const started = play('pulses', { points, durationMs: 100, loop: true, interpolation: 'step' });
    await vi.advanceTimersByTimeAsync(60_000);
    await started;
    // The frame of 300 ms was skipped: at 330 it is no longer the moment to send it whole.
    expect(frames.slice(0, 6).map(({ at }) => at)).toEqual([0, 100, 200, 330, 400, 500]);
    expect(frames.at(-1)!.at).toBe(60_000);
    expect(new Set(frames.map(({ frame }) => frame.points.map(({ value }) => value).join()))).toEqual(
      new Set(['0,10,20,30']),
    );
    await end();
  });

  it('starts on the rhythm of what already plays on the device', async () => {
    const { frames, play, core, end } = await start([PULSES, { ...PULSES, key: 'others' }, FREQUENCY]);
    await play('pulses', { points: values([[0, 10], [500, 20]]), loop: true });
    await vi.advanceTimersByTimeAsync(130);
    void core.play('fake_box', 'others', { points: values([[0, 10], [500, 20]]), loop: true });
    await vi.advanceTimersByTimeAsync(270);
    expect(frames.filter(({ frame }) => frame.capability === 'others').map(({ at }) => at)).toEqual([200, 300, 400]);
    await end();
  });

  it('follows a script of positions with ordinary moves, skipping those too short for the device', async () => {
    const { commands, play, end } = await start([STROKE]);
    const script = values([[0, 0], [500, 100], [540, 90], [1_000, 0], [9_000, 50], [9_040, 70]]);
    const { delivery } = await play('stroke', { points: script });
    expect(delivery).toBe('confirmed');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(commands).toEqual([
      { at: 0, command: { capability: 'stroke', value: 100, durationMs: 500 } },
      { at: 500, command: { capability: 'stroke', value: 0, durationMs: 500 } },
      // The longest move the device takes: it arrives early.
      { at: 1_000, command: { capability: 'stroke', value: 50, durationMs: 5_000 } },
      { at: 9_000, command: { capability: 'stroke', value: 70, durationMs: 100 } },
    ]);
    await end();
  });

  it('gives several moves at once to a device that keeps them', async () => {
    const buffered: Capability = { ...STROKE, pattern: { stepMs: 100, pointsPerFrame: 2 } };
    const { frames, play, end } = await start([buffered]);
    void play('stroke', { points: values([[0, 0], [300, 100], [500, 0]]), loop: true });
    await vi.advanceTimersByTimeAsync(1_200);
    const points = [
      { value: 100, durationMs: 300, with: {} },
      { value: 0, durationMs: 200, with: {} },
    ];
    expect(frames).toEqual([0, 500, 1_000].map((at) => ({ at, frame: { capability: 'stroke', points } })));
    await end();
  });

  it('is played on any other level with commands, only when the value changes', async () => {
    const { commands, play, end } = await start([LEVEL]);
    await play('level', { points: values([[0, 10], [400, 30], [1_000, 30]]), loop: true });
    await vi.advanceTimersByTimeAsync(1_250);
    expect(commands.map(({ at, command }) => [at, command.value])).toEqual([
      [0, 10],
      [100, 15],
      [200, 20],
      [300, 25],
      [400, 30],
      [1_000, 10],
      [1_100, 15],
      [1_200, 20],
    ]);
    await end();
  });

  it('obeys the ceilings of the moment and never rises faster than allowed', async () => {
    const limited = { ...PULSES, limits: { max: 80, maxRise: 100 } };
    const { core, frames, play, end } = await start([limited, FREQUENCY]);
    core.server.devices.setLimit('fake_box', { capability: 'frequency', max: 100, maxRise: null });
    const points = [{ atMs: 0, value: 100, with: { frequency: 240 } }];
    const result = await play('pulses', { points, durationMs: 5_000, loop: true, interpolation: 'step' });
    expect(result).toMatchObject({ limited: true });
    await vi.advanceTimersByTimeAsync(1_000);
    const played = () => frames.flatMap(({ frame }) => frame.points);
    // 100 per second is 2.5 per slice, rounded towards rest.
    expect(played().slice(0, 4).map(({ value }) => value)).toEqual([2, 5, 7, 10]);
    expect(Math.max(...played().map(({ value }) => value))).toBe(80);
    expect(played().every((point) => point.with.frequency === 100)).toBe(true);

    core.server.devices.setLimit('fake_box', { capability: 'pulses', max: 30, maxRise: null });
    await vi.advanceTimersByTimeAsync(100);
    expect(played().at(-1)!.value).toBe(30);
    await end();
  });

  it('is replaced by whatever comes later, and ends at the safe value when asked', async () => {
    const { core, frames, commands, play, state, end } = await start([PULSES, FREQUENCY]);
    const forEver: Pattern = { points: values([[0, 10], [500, 50]]), loop: true };
    await play('pulses', forEver);
    await vi.advanceTimersByTimeAsync(150);
    await core.play('fake_box', 'pulses', { points: values([[0, 60]]), durationMs: 1_000, loop: true });
    await vi.advanceTimersByTimeAsync(100);
    expect(frames.at(-1)!.frame.points[3]!.value).toBe(60);

    await core.send('fake_box', 'pulses', 20);
    const count = frames.length;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(frames).toHaveLength(count);
    expect(state()).toMatchObject({ 'capability.pulses': 20 });
    expect(state()).not.toHaveProperty('pattern.pulses');

    await core.play('fake_box', 'pulses', forEver);
    await core.endPattern('fake_box', 'pulses');
    expect(commands.at(-1)!.command).toEqual({ capability: 'pulses', value: 0 });
    // Nothing plays any more: asking again does not touch the value.
    await core.send('fake_box', 'pulses', 20);
    await core.endPattern('fake_box', 'pulses');
    expect(state()).toMatchObject({ 'capability.pulses': 20 });
    await end();
  });

  it('is cut by a general stop, by the loss of the device and by its removal', async () => {
    const { core, box, frames, commands, play, state, end } = await start([PULSES, FREQUENCY]);
    const forEver: Pattern = { points: values([[0, 10], [500, 50]]), loop: true };
    const isOver = async () => {
      const count = frames.length;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(frames).toHaveLength(count);
      expect(state()).not.toHaveProperty('pattern.pulses');
    };
    await play('pulses', forEver);
    await vi.advanceTimersByTimeAsync(250);
    await core.stop();
    expect(commands.at(-1)!.command).toEqual({ capability: 'pulses', value: 0 });
    await isOver();
    await expect(play('pulses', forEver)).rejects.toMatchObject({ code: 'general_stop_active' });

    core.release();
    await play('pulses', forEver);
    box.handle.setUnavailable();
    await isOver();
    await expect(play('pulses', forEver)).rejects.toMatchObject({ code: 'device_unavailable' });

    box.handle.setAvailable();
    await vi.advanceTimersByTimeAsync(100);
    await play('pulses', forEver);
    await core.server.integrations.setEnabled('fake', false);
    await isOver();
    await end();
  });

  it('ends at the safe value once several frames in a row did not leave', async () => {
    const { box, commands, play, state, end } = await start([PULSES, FREQUENCY]);
    await play('pulses', { points: values([[0, 10], [500, 50]]), loop: true });
    box.play = () => Promise.reject(new Error('lost'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(commands).toEqual([{ at: 300, command: { capability: 'pulses', value: 0 } }]);
    expect(state()).toMatchObject({ 'capability.pulses': 0 });

    await expect(play('pulses', { points: values([[0, 10]]), durationMs: 100 })).rejects.toMatchObject({
      code: 'delivery_failed',
    });
    expect(state()).not.toHaveProperty('pattern.pulses');
    await end();
  });

  it('does not outlast how long the capability may be active', async () => {
    const heat: Capability = { ...PULSES, limits: { max: 80, maxActiveMs: 1_000 } };
    const { core, frames, play, state, end } = await start([heat, FREQUENCY]);
    await play('pulses', { points: values([[0, 50]]), durationMs: 100, loop: true });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(frames.at(-1)!.at).toBeLessThanOrEqual(1_000);
    expect(state()).toMatchObject({ 'capability.pulses': 0 });
    expect(core.server.devices.get('fake_box').isActive).toBe(false);
    await end();
  });

  it('waits for the command already on its way', async () => {
    const { core, box, frames, end, play } = await start([PULSES, FREQUENCY]);
    const answer = deferred<'confirmed'>();
    box.answer = () => answer.promise;
    const sent = core.send('fake_box', 'pulses', 5);
    const played = play('pulses', { points: values([[0, 10]]), durationMs: 100 });
    await vi.advanceTimersByTimeAsync(0);
    expect(frames).toHaveLength(0);
    answer.resolve('confirmed');
    await sent;
    await played;
    expect(frames).toHaveLength(1);
    await end();
  });

  it('is refused when it does not suit the device, and known by who asked for it', async () => {
    const { core, play, end } = await start([PULSES, FREQUENCY, STROKE]);
    const cases: [string, Pattern, string][] = [
      ['frequency', { points: values([[0, 10]]), durationMs: 100 }, 'not_playable'],
      ['pulses', { points: values([[0, 101]]), durationMs: 100 }, 'value_out_of_range'],
      ['pulses', { points: values([[100, 10], [100, 20]]) }, 'invalid_pattern'],
      ['pulses', { points: values([[0, 10], [500, 20]]), durationMs: 400 }, 'invalid_pattern'],
      ['pulses', { points: values([[0, 10]]) }, 'invalid_pattern'],
      ['pulses', { points: [{ atMs: 0, value: 1, with: { stroke: 1 } }], durationMs: 100 }, 'invalid_pattern'],
      ['pulses', { points: [{ atMs: 0, value: 1, with: { frequency: 1 } }], durationMs: 100 }, 'value_out_of_range'],
      [
        'pulses',
        { points: [{ atMs: 0, value: 1, with: { frequency: 20 } }, { atMs: 100, value: 1 }] },
        'invalid_pattern',
      ],
      ['stroke', { points: values([[0, 1], [500, 2]]), interpolation: 'step' }, 'invalid_pattern'],
      ['nope', { points: values([[0, 1]]) }, 'unknown_capability'],
    ];
    for (const [capability, pattern, code] of cases) {
      await expect(play(capability, pattern), code).rejects.toMatchObject({ code });
    }
    expect(core.accepted).toEqual([]);

    await play('pulses', { points: values([[0, 1], [500, 2]]), loop: true });
    expect(core.accepted).toEqual<AcceptedCommand[]>([
      {
        at: expect.any(Number) as number,
        userId: 'tester',
        tokenId: null,
        device: 'fake_box',
        capability: 'pulses',
        requested: null,
        applied: null,
        limitedBy: null,
        durationMs: 500,
        pattern: { points: 2, loop: true },
      },
    ]);
    await end();
  });
});

describe('Patterns over HTTP', () => {
  it('begin, are refused and end like commands', async () => {
    const box = new FakeBox();
    const { server, send, state } = await startWithBoxes([box]);
    box.handle.setAvailable({ capabilities: { level: 0, light: false } });
    const pattern = { points: values([[0, 90]]), durationMs: 60_000, loop: true };
    const path = '/devices/fake_box/patterns';
    expect(await send('POST', path, { capability: 'level', pattern })).toMatchObject({
      status: 200,
      body: { limited: true, loop: true, durationMs: 60_000, delivery: 'confirmed' },
    });
    expect(await state()).toMatchObject({ 'pattern.level': 'loop', 'capability.level': 80 });
    expect((await send('GET', '/devices/fake_box/state')).status).toBe(200);

    const { cookie } = await signInAs(server, 'viewer');
    expect((await browser(server, cookie)('POST', path, { capability: 'level', pattern })).status).toBe(403);
    expect((await browser(server, cookie)('DELETE', `${path}/level`)).status).toBe(403);
    expect((await send('POST', path, { capability: 'light', pattern })).body.error.code).toBe('not_playable');
    const tooMany = Array.from({ length: 5_001 }, (_, atMs) => ({ atMs, value: 1 }));
    expect((await send('POST', path, { capability: 'level', pattern: { points: tooMany } })).status).toBe(400);

    expect((await send('DELETE', `${path}/level`)).status).toBe(204);
    expect(await state()).toMatchObject({ 'capability.level': 0 });
  });
});
