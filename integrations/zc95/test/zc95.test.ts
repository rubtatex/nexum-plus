import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CommandRefusal, type FlowResult, type IntegrationManifest } from '@nexumplus/sdk';
import { FakeSerial, textsOf } from '@nexumplus/sdk/testing';
import { startTestCore } from '@nexumplus/core/testing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { Refusal } from '../src/box-link.ts';
import { describeBox } from '../src/descriptor.ts';
import { parseEntry } from '../src/entry.ts';
import { fromJson, toJson, type Pattern } from '../src/patterns.ts';
import { Decoder, encode, fromWire, parsePowerStatus, toWire, type Message } from '../src/protocol.ts';
import { FakeZc95 } from './fake-zc95.ts';

const ROOT = new URL('../', import.meta.url);
const PORT = '/dev/ttyUSB0';
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, ROOT), 'utf8')) as unknown;
const pause = (durationMs: number) => new Promise((resolve) => setTimeout(resolve, durationMs));

async function plug(prepare?: (box: FakeZc95) => void) {
  const serial = new FakeSerial();
  const box = new FakeZc95();
  prepare?.(box);
  const port = serial.plug({ path: PORT, vendorId: '0403', productId: '6001' }, box.peer);
  const core = await startTestCore({ integrationsPath: fileURLToPath(new URL('../', ROOT)), hardware: { serial } });
  onTestFinished(core.close);
  return { serial, box, port, core, configure: () => core.configure('zc95', [{ port: PORT }]) };
}

async function start(prepare?: (box: FakeZc95) => void) {
  const setup = await plug(prepare);
  await setup.configure();
  await vi.waitFor(() => expect(setup.core.state('zc95').available).toBe(true), 3_000);
  const { box, core } = setup;
  /** With `Toggle` running. */
  const run = async () => {
    await core.send('zc95', 'pattern', 'Toggle');
    box.received.length = 0;
  };
  box.received.length = 0;
  return { ...setup, run };
}

/** What it may answer to whoever drives it. */
const REFUSALS = [
  new Refusal('busy', 'SetPower'),
  new CommandRefusal('', 'No pattern is running'),
  new CommandRefusal('', 'The pattern "Toggle" is not running'),
  new CommandRefusal('', 'The box was stopped meanwhile'),
];

describe('The messages of a ZC95', () => {
  it('are found in pieces of any size, whatever surrounds them', () => {
    const found: Message[] = [];
    const decoder = new Decoder((message) => found.push(message));
    const bytes = Buffer.concat([
      Buffer.from('boot\x03'),
      encode({ Type: 'é', MsgId: 1 }),
      Buffer.from('\x02{"Type":"cut\x02{"Type":"B","MsgId":2}\x03noise\x02{bad}\x03\x02[]\x03\x02{"Type":"C"}\x03'),
      encode({ Type: 'D', MsgId: 3 }),
    ]);
    for (const byte of bytes) decoder.push(Uint8Array.of(byte));
    expect(found).toEqual([
      { Type: 'é', MsgId: 1 },
      { Type: 'B', MsgId: 2 },
      { Type: 'D', MsgId: 3 },
    ]);
  });

  it('carry power times ten, rounded down on the way back', () => {
    expect([0, 1, 29, 57, 100].map(toWire)).toEqual([0, 10, 290, 570, 1000]);
    expect([0, 9, 10, 183, 999, 1000].map(fromWire)).toEqual([0, 0, 1, 18, 99, 100]);
    const Channels = [
      { Channel: 1, OutputPower: 5, MaxOutputPower: 183, PowerLimit: 1000 },
      { Channel: 2, OutputPower: 5, MaxOutputPower: 1001, PowerLimit: 1000 },
      { Channel: 5, OutputPower: 5, MaxOutputPower: 10, PowerLimit: 1000 },
      { Channel: 3, OutputPower: 5, MaxOutputPower: 10 },
      null,
    ];
    expect(parsePowerStatus({ Type: 'PowerStatus', MsgId: -1, Channels })).toEqual([{ channel: 1, output: 0, level: 18, dial: 100 }]);
    expect(parsePowerStatus({ Type: 'PowerStatus', MsgId: -1 })).toEqual([]);
  });

  it('describe patterns that are read back from what is stored', () => {
    const patterns: Pattern[] = fromJson(toJson(fromJson(Object.entries(new FakeZc95().details).map(([Id, rest]) => ({ Id: Number(Id), ...rest })))));
    expect(patterns).toMatchObject([
      { id: 0, name: 'U:Mine', button: 'Shock', items: [{ id: 1, unit: 'us' }] },
      { id: 3, name: 'Toggle', button: '', items: [{ id: 1, min: 500 }, { id: 2, choices: [{ id: 0 }, { id: 1 }] }] },
    ]);
    expect(patterns[1]!.items).toHaveLength(2);
    expect(parseEntry({ port: { path: 'x' }, patterns: 'old' })).toEqual({ port: { path: 'x' }, patterns: [] });
    expect(() => parseEntry({})).toThrow();
  });
});

describe('The description of a ZC95', () => {
  it('keeps patterns apart when their names look the same', () => {
    const pattern = (id: number, name: string): Pattern => ({
      id,
      name,
      button: '',
      items: [{ id: 1, title: 'Speed', type: 'range', min: 0, max: 9, step: 1, unit: '', default: 0 }],
    });
    const { descriptor, patterns } = describeBox({ key: 'k' }, [pattern(1, 'off'), pattern(2, 'Up!'), pattern(3, 'Up!'), pattern(4, 'up?'), pattern(5, '3D')]);
    expect([...patterns.keys()]).toEqual(['off 2', 'Up!', 'Up! 2', 'up?', '3D']);
    expect(descriptor.capabilities?.slice(5).map(({ key }) => key)).toEqual(['off__1', 'up__1', 'up_2__1', 'up_3__1', 'p_3d__1']);
  });

  it('stays within what the server accepts', () => {
    const items = Array.from({ length: 5 }, (_, id) => ({ id, title: 'x'.repeat(500), type: 'range' as const, min: 0, max: 1, step: 1, unit: 'y'.repeat(50), default: 0 }));
    const list = Array.from({ length: 300 }, (_, id) => ({ id, name: `Pattern ${id}`, button: '', items }));
    const { descriptor } = describeBox({ key: 'k' }, list);
    expect(descriptor.capabilities).toHaveLength(256);
    expect(descriptor.capabilities![4]).toMatchObject({ key: 'pattern', options: { length: 256 } });
  });
});

describe('Adding a ZC95', () => {
  it('only asks what it is', async () => {
    const { configure, core, box, port } = await plug();
    await core.configure('zc95');
    expect(box.received).toEqual([]);
    box.silentOn.add('GetPatterns');
    expect(await configure()).toMatchObject({ type: 'created', entry: { record: { title: 'ZC95', uniqueId: 'E66164' } } });
    expect(new Set(box.received.slice(0, 2))).toEqual(new Set(['EOT', 'GetVersion']));
    expect(port.settings).toMatchObject({ baudRate: 115_200 });
    expect(port.written[0]).toEqual(Buffer.from([4]));
    expect(port.written[1]!.toString()).toBe('\x02{"Type":"GetVersion","MsgId":1}\x03');
  });

  it('refuses another device, one that is silent, one already there, and does without a serial number', async () => {
    const { configure, core, port, box, serial } = await plug();
    port.peer = (_, itself) => itself.send('ok\r\n');
    expect(await configure()).toMatchObject({ type: 'form', errors: [{ field: 'port', code: 'not_zc95' }] });
    port.peer = () => {};
    expect(await configure()).toMatchObject({ type: 'form', errors: [{ code: 'timeout' }] });
    expect(port.isOpen).toBe(false);
    port.peer = box.peer;
    expect(await configure()).toMatchObject({ type: 'created' });

    const twin = new FakeZc95();
    serial.plug({ path: 'COM2' }, twin.peer);
    expect(await core.configure('zc95', [{ port: 'COM2' }])).toMatchObject({ type: 'aborted', reason: 'already_configured' });
    twin.serialNumber = undefined;
    expect(await core.configure('zc95', [{ port: 'COM2' }])).toMatchObject({ type: 'created', entry: { record: { uniqueId: null } } });
  });
});

describe('A ZC95', () => {
  it('offers its patterns and what each of them can change', async () => {
    const { core } = await start();
    const { capabilities, info } = core.server.devices.get('zc95').descriptor;
    expect(info).toMatchObject({ firmware: 'v2.0', serialNumber: 'E66164' });
    expect(capabilities.map(({ key }) => key)).toEqual([
      'channel_1', 'channel_2', 'channel_3', 'channel_4', 'pattern', 'u_mine__1', 'u_mine__button', 'toggle__1', 'toggle__2',
    ]);
    expect(capabilities[0]).toMatchObject({ sensitivity: 'high', limits: { max: 100, maxRise: 20 }, linkLoss: 'unknown', safeValue: 0 });
    expect(capabilities[4]).toMatchObject({ safeValue: 'off', options: [{ value: 'off' }, { value: 'U:Mine' }, { value: 'Toggle' }] });
    expect(capabilities[5]).toMatchObject({ role: 'pulse_width', unit: 'µs', sensitivity: 'high', limits: { max: 300 }, when: { in: ['U:Mine'] } });
    expect(capabilities[7]).toMatchObject({ role: 'frequency', unit: 'mHz', min: 500, max: 4000, step: 50 });
    expect(core.state('zc95')).toMatchObject({ 'capability.pattern': 'off', 'capability.channel_1': 0, 'capability.toggle__1': null });
  });

  it('is asked for the details of a pattern in the way it understands', async () => {
    const { core } = await start((box) => (box.acceptsNumbers = false));
    expect(core.server.devices.get('zc95').descriptor.capabilities).toHaveLength(9);
  });

  it('is sent each command as it expects it', async () => {
    const { core, box } = await start();
    await expect(core.send('zc95', 'channel_1', 5)).rejects.toMatchObject({
      code: 'command_refused',
      message: 'No pattern is running',
      refusal: { integration: 'zc95', code: 'nothing_runs' },
    });
    await expect(core.send('zc95', 'toggle__1', 1000)).rejects.toMatchObject({
      message: 'The pattern "Toggle" is not running',
      refusal: { code: 'pattern_not_running' },
    });
    expect(box.received).toEqual([]);

    expect(await core.send('zc95', 'pattern', 'Toggle')).toMatchObject({ delivery: 'confirmed' });
    expect(core.state('zc95')).toMatchObject({ 'capability.pattern': 'Toggle', 'capability.toggle__1': 2000, 'capability.toggle__2': '0', 'attribute.dial_1': 100 });
    await core.send('zc95', 'toggle__1', 500);
    await core.send('zc95', 'toggle__2', '1');
    await core.send('zc95', 'channel_3', 1);
    await vi.waitFor(() => expect(box.set).toEqual([0, 0, 10, 0]));
    expect(box.received).toEqual([
      'PatternStart {"Index":3}',
      'SetPower {"Chan1":0,"Chan2":0,"Chan3":0,"Chan4":0}',
      'PatternMinMaxChange {"MenuId":1,"NewValue":500}',
      'PatternMultiChoiceChange {"MenuId":2,"ChoiceId":1}',
      'SetPower {"Chan1":0,"Chan2":0,"Chan3":10,"Chan4":0}',
    ]);
    await expect(core.send('zc95', 'u_mine__1', 100)).rejects.toMatchObject({ code: 'command_refused' });
  });

  it('does not resume, in the pattern it starts, a rise asked for before', async () => {
    const { core, box, run } = await start();
    const early = core.send('zc95', 'channel_1', 40);
    await run();
    expect(await early.catch(() => 'refused')).toMatchObject({ delivery: 'superseded' });
    await core.send('zc95', 'channel_2', 40);
    await vi.waitFor(() => expect(box.set[1]).toBeGreaterThan(20));
    await core.send('zc95', 'pattern', 'U:Mine');
    await pause(400);
    expect(box).toMatchObject({ running: 0, set: [0, 0, 0, 0] });
    expect(core.state('zc95')).toMatchObject({
      'capability.pattern': 'U:Mine', 'capability.channel_1': 0, 'capability.channel_2': 0, 'limit.channel_1.max': 50,
    });
  });

  it('presses its button, then lets it go', async () => {
    const { core, box } = await start();
    await core.send('zc95', 'pattern', 'U:Mine');
    box.received.length = 0;
    await core.send('zc95', 'u_mine__button', undefined, 100);
    expect(box.received).toEqual(['PatternSoftButton {"Pressed":1}', 'PatternSoftButton {"Pressed":0}']);
  });

  it('changes several channels without losing any', async () => {
    const { core, box, run } = await start();
    await run();
    await Promise.all([core.send('zc95', 'channel_1', 6), core.send('zc95', 'channel_4', 8)]);
    await vi.waitFor(() => expect(box.set).toEqual([60, 0, 0, 80]), 2_000);
    await core.send('zc95', 'channel_1', 0);
    expect(box.set).toEqual([0, 0, 0, 80]);
  });

  it('starts another pattern from zero', async () => {
    const { core, box, run } = await start();
    await run();
    await core.send('zc95', 'channel_1', 4);
    await vi.waitFor(() => expect(box.set[0]).toBe(40));
    await core.send('zc95', 'pattern', 'U:Mine');
    expect(box).toMatchObject({ running: 0, set: [0, 0, 0, 0] });
    expect(core.state('zc95')).toMatchObject({ 'capability.channel_1': 0, 'capability.toggle__1': null, 'capability.u_mine__1': 150 });
    await core.send('zc95', 'pattern', 'off');
    expect(box.running).toBeUndefined();
  });

  it('stays under its dials, and does not rise when one is turned up', async () => {
    const { core, box, run } = await start((fake) => (fake.dials = [53, 1000, 1000, 1000]));
    await run();
    await core.send('zc95', 'channel_1', 9);
    await vi.waitFor(() => expect(box.set[0]).toBe(50), 2_000);
    await vi.waitFor(() => expect(core.state('zc95')).toMatchObject({ 'capability.channel_1': 5, 'attribute.dial_1': 5 }), 2_000);

    box.dials[0] = 20;
    box.sayPower();
    await vi.waitFor(() => expect(box.set[0]).toBe(20));
    expect(core.state('zc95')['capability.channel_1']).toBe(2);
    box.dials[0] = 1000;
    box.sayPower();
    await pause(400);
    expect(box.set[0]).toBe(20);
  });

  it('shows what its box says by itself', async () => {
    const { core, box, run } = await start();
    await run();
    await pause(700);
    box.set[1] = 300;
    box.sayPower();
    box.say({ Type: 'MenuOptionChanged', MsgId: -1, MenuId: 1, Value: 750 });
    box.say({ Type: 'MenuOptionChanged', MsgId: -1, MenuId: 9, Value: 1 });
    box.say({ Type: 'LuaScriptOutput', MsgId: -1, Text: 'hello' });
    expect(core.state('zc95')).toMatchObject({ 'capability.channel_2': 30, 'attribute.output_2': 15, 'capability.toggle__1': 750 });
    box.say({ Type: 'LuaScriptError', MsgId: -1 });
    await vi.waitFor(() => expect(core.state('zc95')['capability.pattern']).toBe('off'));
    expect(box.running).toBeUndefined();
  });

  it('stops at once, before the answer it waits for and whatever was next', async () => {
    const { core, box, run, port } = await start();
    await run();
    port.written.length = 0;
    box.silentOn.add('PatternMinMaxChange');
    const waiting = Promise.allSettled([core.send('zc95', 'toggle__1', 500), core.send('zc95', 'toggle__2', '1')]);
    await pause(20);
    const stopped = core.stop();
    await pause(0);
    expect(port.written.at(-1)).toEqual(Buffer.from([4]));
    expect(box.running).toBeUndefined();
    expect((await stopped).devices).toMatchObject([{ outcome: 'confirmed' }]);
    await waiting;
    expect(box.received).toEqual(['PatternMinMaxChange {"MenuId":1,"NewValue":500}', 'EOT', 'GetVersion']);
    expect(core.state('zc95')).toMatchObject({ 'capability.pattern': 'off', 'capability.channel_1': 0 });
  });

  it('is stopped in the ordinary way when the reset did nothing', async () => {
    const { core, box, run } = await start();
    await run();
    box.ignoresReset = true;
    expect((await core.stop()).devices).toMatchObject([{ outcome: 'confirmed' }]);
    expect(box.received).toEqual(['EOT', 'GetVersion', 'PatternStop']);
    expect(box.running).toBeUndefined();
  });

  it('does not run when its start was not answered', async () => {
    const { core, box } = await start();
    box.silentOn.add('SetPower');
    await expect(core.send('zc95', 'pattern', 'Toggle')).rejects.toMatchObject({ code: 'delivery_failed' });
    expect(box.running).toBeUndefined();
    expect(core.state('zc95')['capability.pattern']).toBe('off');
  });

  it('is unavailable once it no longer answers, and comes back stopped', async () => {
    const { core, box, run } = await start();
    await run();
    await core.send('zc95', 'channel_1', 2);
    await vi.waitFor(() => expect(box.set[0]).toBe(20));
    box.isSilent = true;
    await expect(core.send('zc95', 'toggle__1', 500)).rejects.toMatchObject({ code: 'delivery_failed' });
    expect(core.state('zc95').available).toBe(true);
    await expect(core.send('zc95', 'toggle__1', 500)).rejects.toBeDefined();
    await vi.waitFor(() => expect(core.state('zc95').available).toBe(false));
    box.isSilent = false;
    await vi.waitFor(() => expect(core.state('zc95').available).toBe(true), 8_000);
    expect(core.state('zc95')).toMatchObject({ 'capability.pattern': 'off', 'capability.channel_1': 0 });
    expect(box.running).toBeUndefined();
  }, 12_000);

  it('gives up on a stop nobody answers in time for the server', async () => {
    const { core, box, run } = await start();
    await run();
    box.isSilent = true;
    const startedAt = performance.now();
    expect((await core.stop()).devices).toMatchObject([{ outcome: 'not_sent' }]);
    expect(performance.now() - startedAt).toBeLessThan(1_500);
  });

  it('survives a cable that is pulled, takes new scripts, and refuses another box', async () => {
    const { core, serial, box, run } = await start();
    await run();
    serial.unplug(PORT);
    await vi.waitFor(() => expect(core.state('zc95').available).toBe(false));
    box.details = { 0: { Name: 'New', ButtonA: '', MenuItems: [] }, 4: box.details[3]! };
    serial.plug({ path: '/dev/ttyUSB1', vendorId: '0403', productId: '6001' }, box.peer);
    await vi.waitFor(() => expect(core.state('zc95').available).toBe(true), 4_000);
    expect(box.running).toBeUndefined();
    await core.send('zc95', 'pattern', 'Toggle');
    expect(box.running).toBe(4);

    serial.unplug('/dev/ttyUSB1');
    box.serialNumber = 'OTHER';
    serial.plug({ path: PORT, vendorId: '0403', productId: '6001' }, box.peer);
    await vi.waitFor(() => expect(box.received.at(-1)).toBe('GetVersion'), 4_000);
    await pause(100);
    expect(core.state('zc95').available).toBe(false);
  }, 12_000);

  it('stops when it is disabled, is still described afterwards, and stops with the server', async () => {
    const { core, box, port, run } = await start();
    await run();
    await core.server.integrations.setEnabled('zc95', false);
    expect(box.running).toBeUndefined();
    expect(port.isOpen).toBe(false);
    box.isSilent = true;
    await core.server.integrations.setEnabled('zc95', true);
    expect(core.server.devices.get('zc95').descriptor.capabilities).toHaveLength(9);
    box.isSilent = false;
    await vi.waitFor(() => expect(core.state('zc95').available).toBe(true), 6_000);
    await run();
    await core.server.generalStop.shutDown();
    expect(box.running).toBeUndefined();
  }, 12_000);

  it('has every text of its own in French and German', async () => {
    const { core, serial, port, configure } = await plug();
    port.peer = (_, itself) => itself.send('?');
    const views = [await configure()];
    serial.unplug(PORT);
    views.push(await core.configure('zc95'));
    const steps = views.map((view) => (view.type === 'aborted' ? { ...view, type: 'abort' } : view) as FlowResult);
    // Names of patterns and of their settings belong to the box.
    const texts = textsOf(readJson('manifest.json') as IntegrationManifest, describeBox({ key: 'k' }, []).descriptor, ...steps, ...REFUSALS);
    expect(texts).toEqual(expect.arrayContaining(['This is not a ZC95', 'No free serial port', 'Dial 1']));
    for (const language of ['fr', 'de']) {
      const translations = readJson(`translations/${language}.json`) as Record<string, string>;
      const toKey = (text: string) =>
        text
          .replace(/^(Channel|Dial|Output) \d$/, '$1 {number}')
          .replace(/"Toggle"/, '"{pattern}"')
          .replace(/: busy$/, ': {reason}');
      const isTranslated = (text: string) => toKey(text) in translations;
      expect(texts.filter((text) => !isTranslated(text) && !text.includes(PORT)), language).toEqual([]);
    }
  });
});
