import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FlowResult, IntegrationManifest } from '@nexumplus/sdk';
import { FakeSerial, textsOf } from '@nexumplus/sdk/testing';
import { startTestCore } from '@nexumplus/core/testing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { describeBox, toCapabilities, toCommand } from '../src/descriptor.ts';
import { MODES, PARAMETERS } from '../src/modes.ts';
import { parseStatus } from '../src/protocol.ts';
import { Fake2b } from './fake-2b.ts';

const ROOT = new URL('../', import.meta.url);
const PORT = '/dev/ttyUSB0';
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, ROOT), 'utf8')) as unknown;

async function plug() {
  const serial = new FakeSerial();
  const box = new Fake2b();
  const port = serial.plug({ path: PORT, vendorId: '0403', productId: '6001' }, box.peer);
  const core = await startTestCore({ integrationsPath: fileURLToPath(new URL('../', ROOT)), hardware: { serial } });
  onTestFinished(core.close);
  const sent = () => port.written.map(String);
  return { serial, box, port, core, sent, configure: () => core.configure('estim_2b', [{ port: PORT }]) };
}

async function start(prepare?: (box: Fake2b) => void) {
  const setup = await plug();
  prepare?.(setup.box);
  await setup.configure();
  await vi.waitFor(() => expect(setup.core.state('2b').available).toBe(true));
  setup.port.written.length = 0;
  /** Everything but questions. */
  const commands = () => setup.sent().filter((line) => line !== '\r');
  return { ...setup, commands };
}

describe('The status of a 2B', () => {
  it('is halved, except what is not a level', () => {
    expect(parseStatus('612:40:20:100:60:0:L:0:2.106')).toEqual({
      battery: 'full',
      a: 20,
      b: 10,
      c: 50,
      d: 30,
      mode: 0,
      power: 'low',
      joined: false,
      firmware: '2.106',
    });
    expect(parseStatus('612:0:198:4:200:13:H:1:2.106')).toMatchObject({ a: 0, b: 99, c: 2, d: 100, mode: 13, power: 'high', joined: true });
    expect(parseStatus('612:41:1:101:60:0:L:0:2.106')).toMatchObject({ a: 20.5, b: 0.5, c: 50.5 });
  });

  it.each([
    [721, 'mains'],
    [720, 'full'],
    [551, 'full'],
    [550, 'medium'],
    [526, 'medium'],
    [525, 'low'],
    [501, 'low'],
    [500, 'critical'],
    [0, 'critical'],
  ])('reads %i as a battery that is %s', (reading, battery) => {
    expect(parseStatus(`${reading}:0:0:0:0:0:L:0:2.106`)?.battery).toBe(battery);
  });

  it.each([
    '',
    'ERR',
    '612:40:20:100:60:0:L:0',
    '612:40:20:100:60:0:L:0:2.106:1',
    '612:x:20:100:60:0:L:0:2.106',
    '612::20:100:60:0:L:0:2.106',
    '612:-2:20:100:60:0:L:0:2.106',
    '612:40:20:100:60:0:M:0:2.106',
    '612:40:20:100:60:0:L:2:2.106',
    '612:40:20:100:60:0:L:0:',
  ])('is refused when it is "%s"', (line) => {
    expect(parseStatus(line)).toBeUndefined();
  });

  it('gives each parameter to the capability of the mode, and none to a mode nobody knows', () => {
    const read = (mode: number) => toCapabilities(parseStatus(`612:0:0:100:60:${mode}:L:0:2.106`)!);
    expect(read(0)).toMatchObject({ mode: 'pulse', pulse_rate: 50, pulse_feel: 30, bounce_rate: null });
    expect(read(2)).toMatchObject({ mode: 'continuous', continuous_feel: 50, pulse_feel: null });
    expect(read(14)).toMatchObject({ mode: null, pulse_rate: null, pulse_feel: null });
    for (const { value } of MODES) {
      const slots = PARAMETERS.filter(({ modes }) => modes.includes(value)).map(({ slot }) => slot);
      expect(slots, value).toEqual(['continuous', 'throb', 'thrust'].includes(value) ? ['c'] : ['c', 'd']);
    }
  });
});

describe('What is sent to a 2B', () => {
  it('goes to the ends of the ranges', () => {
    expect(toCommand('channel_a', 100)).toBe('A100');
    expect(toCommand('channel_b', 0)).toBe('B0');
    expect(toCommand('pulse_rate', 2)).toBe('C2');
    expect(toCommand('pulse_feel', 98)).toBe('D98');
  });

  it.each([
    ...['channel_a', 'channel_b'].flatMap((key) => [101, -1, 20.5, NaN, Infinity, '5', null, true].map((value) => [key, value] as const)),
    ...PARAMETERS.flatMap(({ key }) => [99, 100, 1, 0, 50.5, NaN, null].map((value) => [key, value] as const)),
  ])('is never "%s" at %s, which the box would take', (key, value) => {
    expect(() => toCommand(key, value)).toThrow(RangeError);
  });
});

describe('Adding a 2B', () => {
  it('asks what answers, and nothing else', async () => {
    const { configure, core, port, sent } = await plug();
    const flow = await core.configure('estim_2b');
    expect(flow).toMatchObject({ type: 'form', fields: [{ options: [{ value: PORT }] }] });
    expect(sent()).toEqual([]);
    expect(await configure()).toMatchObject({ type: 'created', entry: { record: { title: '2B' } } });
    expect(new Set(sent())).toEqual(new Set(['\r']));
    expect(port.settings).toMatchObject({ baudRate: 9_600 });
  });

  it('refuses another device, one that is silent, and a port that is taken', async () => {
    const { configure, core, serial, box, port } = await plug();
    box.answer = () => 'unknown command';
    expect(await configure()).toMatchObject({ type: 'form', errors: [{ field: 'port', code: 'not_2b' }] });
    box.answer = () => undefined;
    expect(await configure()).toMatchObject({ type: 'form', errors: [{ code: 'timeout' }] });
    expect(port.isOpen).toBe(false);
    expect(core.deviceIds()).toEqual([]);

    const view = await core.configure('estim_2b');
    await serial.open(PORT, { baudRate: 9_600 });
    if (view.type !== 'form') throw new Error('No form');
    expect(await core.server.flows.submit(view.id, view.step, { port: PORT })).toMatchObject({ errors: [{ code: 'port_in_use' }] });
    serial.unplug(PORT);
    expect(await core.configure('estim_2b')).toMatchObject({ type: 'aborted', reason: 'no_port' });
  });
});

describe('A 2B', () => {
  it('is shown as it is, and sent nothing when it comes', async () => {
    const { core, commands } = await start((box) => Object.assign(box, { a: 20, mode: 5, joined: 1, power: 'H' }));
    expect(core.state('2b')).toMatchObject({
      'capability.channel_a': 20,
      'capability.channel_b': 0,
      'capability.mode': 'wave',
      'capability.flow': 50,
      'capability.granularity': 50,
      'capability.pulse_rate': null,
      'capability.power': 'high',
      'attribute.battery': 'full',
      'attribute.joined': true,
    });
    expect(core.server.devices.get('2b').descriptor.info.firmware).toBe('2.106');
    expect(commands()).toEqual([]);
  });

  it('is sent each command as it expects it', async () => {
    const { core, commands } = await start();
    const send = async (capability: string, value: string | number) =>
      expect(await core.send('2b', capability, value), capability).toMatchObject({ delivery: 'confirmed' });
    await send('mode', 'training');
    await send('jump_size', 2);
    await send('pulse_feel', 98);
    await send('mode', 'continuous');
    await send('continuous_feel', 33);
    await send('power', 'high');
    await send('power', 'low');
    await send('channel_b', 0);
    expect(commands()).toEqual(['M13\r', 'C2\r', 'D98\r', 'M2\r', 'C33\r', 'H\r', 'L\r', 'B0\r']);
    for (const [capability, value] of [['channel_a', 101], ['channel_a', -1], ['flow', 1], ['flow', 99], ['pulse_feel', 99]] as const) {
      await expect(core.send('2b', capability, value)).rejects.toMatchObject({ code: 'value_out_of_range' });
    }
    expect(commands()).toHaveLength(8);
  });

  it('goes up to 100', async () => {
    const { core, box, commands } = await start((fake) => Object.assign(fake, { a: 97 }));
    core.server.devices.setLimit(core.server.devices.get('2b').id, { capability: 'channel_a', max: null, maxRise: null });
    await core.send('2b', 'channel_a', 100);
    await vi.waitFor(() => expect(box.a).toBe(100), 3_000);
    expect(commands().at(-1)).toBe('A100\r');
    expect(core.state('2b')['capability.channel_a']).toBe(100);
  });

  it('shows what another program set beyond the ranges, sends none of it back, and can still be changed', async () => {
    const { core, box, commands } = await start((fake) => Object.assign(fake, { a: 101, c: 100, d: 0 }));
    expect(core.state('2b')).toMatchObject({ 'capability.channel_a': 101, 'capability.pulse_rate': 100, 'capability.pulse_feel': 0 });
    expect(await core.send('2b', 'mode', 'bounce')).toMatchObject({ delivery: 'confirmed' });
    expect(core.state('2b')).toMatchObject({ 'capability.bounce_rate': 100, 'capability.pulse_feel': 0 });
    expect(await core.send('2b', 'bounce_rate', 98)).toMatchObject({ delivery: 'confirmed' });
    expect(await core.send('2b', 'channel_a', 30)).toMatchObject({ delivery: 'confirmed' });
    expect(commands()).toEqual(['M1\r', 'C98\r', 'A30\r']);
    expect(box).toMatchObject({ a: 30, c: 98, d: 0 });
  });

  it('rises progressively, even while its status is read', async () => {
    const { core, box, commands } = await start();
    const unwatch = core.watch('2b');
    const startedAt = performance.now();
    expect(await core.send('2b', 'channel_a', 12)).toMatchObject({ delivery: 'ramping' });
    await vi.waitFor(() => expect(box.a).toBe(12), 3_000);
    unwatch();
    expect(performance.now() - startedAt).toBeGreaterThan(450);
    expect(performance.now() - startedAt).toBeLessThan(1_200);
    const levels = commands().map((line) => Number(line.slice(1)));
    expect(levels).toEqual(levels.toSorted((x, y) => x - y));
    expect(core.state('2b')['capability.channel_a']).toBe(12);
  });

  it('does not go on rising in the high range', async () => {
    const { core, box } = await start();
    await core.send('2b', 'channel_a', 60);
    await vi.waitFor(() => expect(box.a).toBeGreaterThan(5));
    await core.send('2b', 'power', 'high');
    const raised = core.send('2b', 'channel_b', 3);
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(box).toMatchObject({ power: 'H', a: 0, b: 3 });
    expect(await raised).toMatchObject({ delivery: 'ramping' });
    expect(core.state('2b')).toMatchObject({ 'capability.channel_a': 0, 'capability.power': 'high' });
    await core.send('2b', 'channel_a', 4);
    await vi.waitFor(() => expect(box.a).toBe(4));
  });

  it('says what it still has when it did not change its range', async () => {
    const { core, box } = await start((fake) => Object.assign(fake, { a: 20 }));
    onTestFinished(core.watch('2b'));
    box.answer = () => box.status;
    expect(await core.send('2b', 'power', 'high')).toMatchObject({ delivery: 'sent' });
    await vi.waitFor(() =>
      expect(core.state('2b')).toMatchObject({ 'capability.channel_a': 20, 'capability.power': 'low' }),
    );
  });

  it('is read often only while someone looks, and tells what was turned on it', async () => {
    const { core, box, sent } = await start();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(sent()).toEqual([]);
    const unwatch = core.watch('2b');
    box.a = 7.5;
    box.mode = 14;
    await vi.waitFor(() => expect(core.state('2b')).toMatchObject({ 'capability.channel_a': 7.5, 'capability.mode': null }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(sent().length).toBeLessThanOrEqual(5);
    unwatch();
  });

  it('says what it really has when it does not follow', async () => {
    const { core, box } = await start();
    onTestFinished(core.watch('2b'));
    box.answer = () => box.status;
    expect(await core.send('2b', 'mode', 'wave')).toMatchObject({ delivery: 'sent' });
    await vi.waitFor(() => expect(core.state('2b')['capability.mode']).toBe('pulse'));
  });

  it('stops with one command', async () => {
    const { core, box, commands } = await start((fake) => Object.assign(fake, { a: 40, b: 30, mode: 1, c: 20 }));
    expect((await core.stop()).devices).toMatchObject([{ id: '2b', outcome: 'confirmed' }]);
    expect(commands()).toEqual(['K\r']);
    expect(box).toMatchObject({ a: 0, b: 0, c: 20, d: 50, mode: 1, power: 'L' });
    expect(core.state('2b')).toMatchObject({ 'capability.channel_a': 0, 'capability.channel_b': 0 });
  });

  it('is off before it leaves the high range', async () => {
    const { core, box, commands } = await start((fake) => Object.assign(fake, { a: 40, b: 30, power: 'H' }));
    expect((await core.stop()).devices).toMatchObject([{ id: '2b', outcome: 'confirmed' }]);
    expect(commands()).toEqual(['K\r', 'L\r']);
    expect(box).toMatchObject({ a: 0, b: 0, power: 'L' });
    expect(core.state('2b')).toMatchObject({ 'capability.channel_a': 0, 'capability.power': 'low' });
  });

  it('is told channel by channel when that was not enough', async () => {
    const { core, box, commands } = await start((fake) => Object.assign(fake, { a: 40, b: 30 }));
    box.answer = (line) => (line === 'K' || line === 'L' ? box.status : box.obey(line));
    expect((await core.stop()).devices).toMatchObject([{ outcome: 'confirmed' }]);
    expect(commands()).toEqual(['K\r', 'L\r', 'A0\r', 'B0\r']);
  });

  it('is told otherwise when it does not answer the first command', async () => {
    const { core, box, commands } = await start((fake) => Object.assign(fake, { a: 40, b: 30 }));
    box.answer = (line) => (line === 'K' ? undefined : box.obey(line));
    expect((await core.stop()).devices).toMatchObject([{ outcome: 'confirmed' }]);
    expect(commands()).toEqual(['K\r', 'L\r']);
    expect(box).toMatchObject({ a: 0, b: 0 });
  });

  it('is never said to be stopped when it still has something, or does not say', async () => {
    const { core, box, commands } = await start((fake) => Object.assign(fake, { a: 40, b: 30 }));
    box.answer = () => box.status;
    expect((await core.stop()).devices).not.toMatchObject([{ outcome: 'confirmed' }]);
    core.release();
    box.answer = () => undefined;
    const before = commands().length;
    expect((await core.stop()).devices).not.toMatchObject([{ outcome: 'confirmed' }]);
    // All of it leaves before the port is closed for want of an answer.
    expect(commands().slice(before)).toEqual(['K\r', 'L\r', 'A0\r', 'B0\r']);
  });

  it('stops before what was waiting, which never leaves', async () => {
    const { core, box, port, commands } = await start((fake) => Object.assign(fake, { a: 40 }));
    box.answer = () => undefined;
    const waiting = [core.send('2b', 'mode', 'wave'), core.send('2b', 'pulse_rate', 80), core.send('2b', 'channel_b', 1)];
    const outcomes = Promise.allSettled(waiting);
    await vi.waitFor(() => expect(commands()).toEqual(['M5\r']));
    box.answer = (line) => box.obey(line);
    const stopped = core.stop();
    port.send(`${box.obey('M5')}\r\n`);
    expect((await stopped).devices).toMatchObject([{ outcome: 'confirmed' }]);
    await outcomes;
    expect(commands()).toEqual(['M5\r', 'K\r']);
    expect(box).toMatchObject({ a: 0, b: 0, c: 50 });
  });

  it('ignores lines that are not a status, and does not take a late answer for the next one', async () => {
    const { core, box, port } = await start();
    box.answer = (line) => `noise\r\n${box.obey(line)}`;
    expect(await core.send('2b', 'mode', 'bounce')).toMatchObject({ delivery: 'confirmed' });
    box.answer = (line) => {
      const late = box.obey(line);
      setTimeout(() => port.send(`${late}\r\n`), 300);
      return undefined;
    };
    await expect(core.send('2b', 'mode', 'wave')).rejects.toMatchObject({ code: 'delivery_failed' });
    box.answer = (line) => box.obey(line);
    expect(await core.send('2b', 'mode', 'milk')).toMatchObject({ delivery: 'confirmed' });
  });

  it('is unavailable once it no longer answers, then comes back as it is', async () => {
    const { core, box, commands } = await start((fake) => Object.assign(fake, { a: 10 }));
    onTestFinished(core.watch('2b'));
    box.answer = () => undefined;
    await vi.waitFor(() => expect(core.state('2b').available).toBe(false), 3_000);
    expect((await core.stop()).devices).toMatchObject([{ outcome: 'not_sent' }]);
    core.release();
    box.a = 25;
    box.answer = (line) => box.obey(line);
    await vi.waitFor(() => expect(core.state('2b').available).toBe(true), 6_000);
    expect(core.state('2b')['capability.channel_a']).toBe(25);
    expect(commands()).toEqual([]);
  }, 12_000);

  it('survives a cable that is pulled, on another path', async () => {
    const { core, serial, box } = await start();
    serial.unplug(PORT);
    await vi.waitFor(() => expect(core.state('2b').available).toBe(false));
    await expect(core.send('2b', 'mode', 'wave')).rejects.toMatchObject({ code: 'device_unavailable' });
    serial.plug({ path: '/dev/ttyUSB1', vendorId: '0403', productId: '6001' }, box.peer);
    await vi.waitFor(() => expect(core.state('2b').available).toBe(true), 3_000);
  });

  it('goes to zero when it is disabled, and when the server stops', async () => {
    const { core, box, port } = await start((fake) => Object.assign(fake, { a: 40 }));
    await core.server.integrations.setEnabled('estim_2b', false);
    expect(box.a).toBe(0);
    expect(port.isOpen).toBe(false);
    box.a = 40;
    await core.server.integrations.setEnabled('estim_2b', true);
    await vi.waitFor(() => expect(core.state('2b')['capability.channel_a']).toBe(40));
    await core.server.generalStop.shutDown();
    expect(box.a).toBe(0);
  });

  it('declares its limits, and has every text in French and German', async () => {
    const descriptor = describeBox('id');
    for (const capability of descriptor.capabilities ?? []) {
      if (capability.sensitivity !== 'high') continue;
      expect(capability).toMatchObject({ linkLoss: 'unknown', limits: capability.kind === 'level' ? { max: 100, maxRise: 20 } : { maxActiveMs: null } });
      if (capability.kind === 'level') expect(capability.initialLimit).toEqual({ max: 50 });
    }
    const { core, serial, box, configure } = await plug();
    box.answer = () => 'no';
    const views = [await configure()];
    serial.unplug(PORT);
    views.push(await core.configure('estim_2b'));
    const steps = views.map((view) => (view.type === 'aborted' ? { ...view, type: 'abort' } : view) as FlowResult);
    const texts = textsOf(readJson('manifest.json') as IntegrationManifest, descriptor, ...steps);
    expect(texts).toEqual(expect.arrayContaining(['This is not a 2B', 'No free serial port']));
    for (const language of ['fr', 'de']) {
      const translations = readJson(`translations/${language}.json`) as Record<string, string>;
      const isTranslated = (text: string) => text.replace(/^Channel [AB]$/, 'Channel {letter}') in translations;
      expect(texts.filter((text) => !isTranslated(text) && !text.includes(PORT)), language).toEqual([]);
    }
  });
});
