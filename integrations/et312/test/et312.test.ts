import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FlowResult, IntegrationManifest } from '@nexumplus/sdk';
import { FakeSerial, textsOf } from '@nexumplus/sdk/testing';
import { startTestCore } from '@nexumplus/core/testing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { describeBox } from '../src/descriptor.ts';
import { FakeBox } from './fake-box.ts';

const ROOT = new URL('../', import.meta.url);
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, ROOT), 'utf8')) as unknown;
const PATH = '/dev/ttyUSB0';
const LONG = { timeout: 8_000 };

async function start(box = new FakeBox()) {
  const serial = new FakeSerial();
  const port = serial.plug({ path: PATH }, box.peer);
  const core = await startTestCore({ integrationsPath: fileURLToPath(new URL('../', ROOT)), hardware: { serial } });
  let isClosed = false;
  const close = async () => {
    if (!isClosed) await core.close();
    isClosed = true;
  };
  onTestFinished(close);
  return { box, serial, port, core, close, state: () => core.state('et_312') };
}

async function startReady(box = new FakeBox()) {
  const setup = await start(box);
  expect(await setup.core.configure('et312', [{ port: PATH }])).toMatchObject({ type: 'created' });
  await vi.waitFor(() => expect(setup.state().available).toBe(true), LONG);
  return setup;
}

/** Done rising, and acknowledged. */
async function raise({ core, state }: Awaited<ReturnType<typeof start>>, channel: string, value: number) {
  await core.send('et_312', channel, value);
  await reach(state, { [`capability.${channel}`]: value });
}

/** The value the core believes, once what is under way is over. */
const reach = (state: () => Record<string, unknown>, values: Record<string, unknown>) =>
  vi.waitFor(() => expect(state()).toMatchObject(values), LONG);

describe('The flow', () => {
  it('recognises the box by reading its model, without writing anything', async () => {
    const { box, core, port } = await start();
    await core.configure('et312', [{ port: PATH }]);
    expect(port.settings).toMatchObject({ baudRate: 19_200 });
    expect(port.written.slice(0, 2).map((bytes) => bytes.toString('hex'))).toEqual(['00', '3c00fc38']);
    expect(box.writes).toEqual([]);
  });

  it('says when nothing answers, or something else does', async () => {
    const box = new FakeBox();
    const { core } = await start(box);
    box.isOn = false;
    expect(await core.configure('et312', [{ port: PATH }])).toMatchObject({ errors: [{ code: 'no_answer' }] });
    box.isOn = true;
    box.memory.set(0x00fc, 0x0b);
    expect(await core.configure('et312', [{ port: PATH }])).toMatchObject({
      errors: [{ code: 'not_et312' }],
      fields: [{ options: [{ value: PATH }] }],
    });
    expect(core.deviceIds()).toEqual([]);
  });

  it('gives up without a free port', async () => {
    const { core, serial } = await start();
    serial.unplug(PATH);
    expect(await core.configure('et312')).toMatchObject({ type: 'aborted', reason: 'no_port' });
  });
});

describe('The ET-312', () => {
  it('agrees on a key, then reads what the box does and leaves its knobs alone', async () => {
    const box = new FakeBox();
    box.knobs = { a: 128, b: 0 };
    const { port, state, core } = await startReady(box);
    expect(box.key).toBe(0xba);
    expect(port.written.map((bytes) => bytes.toString('hex'))).toContain('2f002f');
    expect(state()).toMatchObject({
      'capability.channel_a': 50,
      'capability.channel_b': 0,
      'capability.mode': '118',
      'capability.multi_adjust': 0,
      'capability.power_level': 'normal',
      'attribute.battery': 72,
      'attribute.plugged_in': false,
      'attribute.control': 'knobs',
    });
    expect(core.server.devices.get('et_312').descriptor.info.firmware).toBe('1.6.0');
    expect(box.writes).toEqual([]);
  });

  it('disables the knobs before the first level, encrypted, and keeps the other channel as it is', async () => {
    const box = new FakeBox();
    box.knobs = { a: 26, b: 51 };
    box.memory.set(0x400f, 0x06);
    const { core, port, state } = await startReady(box);
    port.written.length = 0;
    expect(await core.send('et_312', 'channel_a', 5)).toMatchObject({ delivery: 'confirmed' });
    // Without the flag that jumps to another module.
    expect(box.writes).toEqual([
      [0x4d, 0x40, 0x0f, 0x05, 0xa1],
      [0x4d, 0x40, 0x64, 13, 0xfe],
    ]);
    expect(port.written.at(-1)).toEqual(Buffer.from([0x4d, 0x40, 0x64, 13, 0xfe].map((byte) => byte ^ 0xba)));
    expect(box.levels).toEqual([13, 51]);
    expect(state()).toMatchObject({ 'capability.channel_b': 20, 'attribute.control': 'server' });
  });

  it('rises slowly, and never above its limit', async () => {
    const { core, box, state } = await startReady();
    expect(await core.send('et_312', 'channel_a', 90)).toMatchObject({ applied: 50, delivery: 'ramping' });
    await vi.waitFor(() => expect(box.levels[0]).toBeGreaterThan(5), LONG);
    expect(box.levels[0]).toBeLessThan(40);
    await reach(state, { 'capability.channel_a': 50 });
    expect(box.levels[0]).toBe(128);

    core.server.devices.setLimit('et_312', { capability: 'channel_a', max: null, maxRise: null });
    expect(await core.send('et_312', 'channel_a', 100)).toMatchObject({ applied: 100, limited: false });
  });

  it('does not jump to a level when its knob was lowered unseen', async () => {
    const box = new FakeBox();
    box.knobs = { a: 128, b: 0 };
    const { core, state } = await startReady(box);
    box.knobs.a = 0;
    await expect(core.send('et_312', 'channel_a', 50)).rejects.toMatchObject({
      code: 'command_refused',
      message: 'The knobs moved meanwhile',
      refusal: { integration: 'et312', code: 'knobs_moved' },
    });
    expect(box.levels[0]).toBe(0);
    expect(state()).toMatchObject({ 'capability.channel_a': 0 });
    expect(await core.send('et_312', 'channel_a', 50)).toMatchObject({ delivery: 'ramping' });
    expect(box.levels[0]).toBeLessThan(20);
  });

  it('changes the mode and the multi adjust', async () => {
    const { core, box } = await startReady();
    await core.send('et_312', 'mode', String(0x7a));
    expect(box.memory.get(0x407b)).toBe(0x7a);
    expect(box.writes).toEqual([[0x4d, 0x40, 0x7b, 0x7a, 0x82], [0x5d, 0x40, 0x70, 0x04, 0x12, 0x23]]);
    expect(await core.send('et_312', 'multi_adjust', 50)).toMatchObject({ delivery: 'confirmed' });
    expect(box.memory.get(0x420d)).toBe(135);
  });

  it('starts again from 0 when the power level changes', async () => {
    const setup = await startReady();
    const { core, box, state } = setup;
    await raise(setup, 'channel_b', 1);
    expect(await core.send('et_312', 'power_level', 'high')).toMatchObject({ delivery: 'confirmed' });
    expect(box.memory.get(0x41f4)).toBe(2);
    expect(box.levels).toEqual([0, 0]);
    expect(state()).toMatchObject({ 'capability.channel_b': 0, 'capability.power_level': 'high' });
  });

  it('does not go on rising once the power level changed', async () => {
    const { core, box, state } = await startReady();
    await core.send('et_312', 'channel_a', 40);
    await vi.waitFor(() => expect(box.levels[0]).toBeGreaterThan(10), LONG);
    await core.send('et_312', 'power_level', 'low');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(box.levels).toEqual([0, 0]);
    expect(state()).toMatchObject({ 'capability.channel_a': 0, 'capability.power_level': 'low' });
    expect(await core.send('et_312', 'channel_a', 1)).toMatchObject({ applied: 1 });
  });

  it('stops both channels in one message, whoever had control', async () => {
    const box = new FakeBox();
    box.knobs = { a: 200, b: 200 };
    const { core, state } = await startReady(box);
    expect((await core.stop()).devices).toMatchObject([{ id: 'et_312', outcome: 'confirmed' }]);
    expect(box.writes[0]).toEqual([0x5d, 0x40, 0x64, 0, 0, 0x01]);
    expect(box.levels).toEqual([0, 0]);
    expect(state()).toMatchObject({ 'capability.channel_a': 0, 'attribute.control': 'server' });
  });

  it('writes nothing after a stop of what was asked before', async () => {
    const { core, box } = await startReady();
    const sent = Promise.allSettled([
      core.send('et_312', 'mode', String(0x77)),
      core.send('et_312', 'channel_a', 2),
      core.send('et_312', 'channel_b', 2),
    ]);
    await core.stop();
    await sent;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(box.levels).toEqual([0, 0]);
    expect(box.writes.at(-1)).toEqual([0x5d, 0x40, 0x64, 0, 0, 0x01]);
  });

  it('tries again when one answer is lost, even for a stop', async () => {
    const setup = await startReady();
    const { core, box } = setup;
    await raise(setup, 'channel_a', 2);
    box.answersToLose = 1;
    expect((await core.stop()).devices).toMatchObject([{ outcome: 'confirmed' }]);
    expect(box.levels).toEqual([0, 0]);
  });

  it('reads the knobs only while someone looks', async () => {
    const { core, box, state } = await startReady();
    const count = box.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(box.requests).toHaveLength(count);
    box.knobs.a = 255;
    const end = core.watch('et_312');
    await reach(state, { 'capability.channel_a': 100 });
    end();
  });

  it('becomes unavailable when the box is turned off, and is read again when it is back', async () => {
    const setup = await startReady();
    const { core, box, state } = setup;
    await raise(setup, 'channel_a', 2);
    box.isOn = false;
    await expect(core.send('et_312', 'channel_a', 1)).rejects.toThrow();
    await reach(state, { available: false });
    // Its memory is gone, its key included.
    box.powerCycle();
    box.nextKey = 0x12;
    box.knobs = { a: 51, b: 0 };
    box.requests.length = 0;
    box.isOn = true;
    await reach(state, { available: true, 'capability.channel_a': 20, 'attribute.control': 'knobs' });
    expect(box.key).toBe(0x47);
    expect(box.writes).toEqual([]);
  }, 15_000);

  it('uses the same key after the cable was pulled, and replays nothing', async () => {
    const setup = await startReady();
    const { serial, box, state } = setup;
    await raise(setup, 'channel_a', 2);
    serial.unplug(PATH);
    await reach(state, { available: false });
    box.requests.length = 0;
    serial.plug({ path: PATH }, box.peer);
    await reach(state, { available: true, 'capability.channel_a': 2, 'attribute.control': 'server' });
    expect(box.requests.some(([first]) => first === 0x2f)).toBe(false);
    expect(box.writes).toEqual([]);
  }, 15_000);

  it('uses the key it had kept when the server ended without giving it back', async () => {
    const { core, serial, box, state } = await startReady();
    const [entry] = core.server.integrations.listEntries();
    // A crash: the key could not be given back, and the box still has it.
    serial.unplug(PATH);
    await reach(state, { available: false });
    serial.plug({ path: PATH }, box.peer);
    await core.server.integrations.reloadEntry(entry!.record.id);
    await reach(state, { available: true });
    expect(box.key).toBe(0xba);
  }, 15_000);

  it('ends with both channels at 0, the knobs disabled and the key forgotten', async () => {
    const setup = await startReady();
    const { box, close } = setup;
    box.knobs = { a: 255, b: 255 };
    await raise(setup, 'channel_a', 2);
    await close();
    expect(box.levels).toEqual([0, 0]);
    expect(box.memory.get(0x400f)).toBe(1);
    expect(box.key).toBe(0);
  });
});

it('Every text is in French and German', async () => {
  const { core, box, serial } = await start();
  const steps: unknown[] = [await core.configure('et312')];
  box.isOn = false;
  steps.push(await core.configure('et312', [{ port: PATH }]));
  box.isOn = true;
  box.memory.set(0x00fc, 0);
  steps.push(await core.configure('et312', [{ port: PATH }]));
  serial.unplug(PATH);
  steps.push({ type: 'abort', reason: 'no_port', message: 'No free serial port' });

  const manifest = readJson('manifest.json') as IntegrationManifest;
  const texts = textsOf(manifest, describeBox('id'), ...(steps as FlowResult[])).filter((text) => text !== PATH);
  expect(texts).toContain('This is not an ET-312');
  for (const language of ['fr', 'de']) {
    const translations = readJson(`translations/${language}.json`) as Record<string, string>;
    const toKey = (text: string) =>
      text.replace(/^Channel [AB]$/, 'Channel {letter}').replace(/^(Audio|Random|Phase) \d$/, '$1 {number}');
    expect(texts.filter((text) => !(toKey(text) in translations)), language).toEqual([]);
    expect(Object.values(translations).filter((text) => /[^\u00a0\u202f][?]/.test(text) && language === 'fr')).toEqual([]);
  }
});
