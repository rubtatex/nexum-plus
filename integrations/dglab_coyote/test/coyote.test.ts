import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FlowResult, IntegrationManifest } from '@nexumplus/sdk';
import { FakeBluetooth, textsOf } from '@nexumplus/sdk/testing';
import { startTestCore, type TestCore } from '@nexumplus/core/testing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { describeCoyote } from '../src/descriptors.ts';
import { addCoyote2, addCoyote3, record, type FakeCoyote } from './fakes.ts';

const ROOT = new URL('../', import.meta.url);
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, ROOT), 'utf8')) as unknown;
const SILENT = '0000000000000065';

async function start(add: (bluetooth: FakeBluetooth) => FakeCoyote) {
  const bluetooth = new FakeBluetooth();
  const coyote = add(bluetooth);
  const core = await startTestCore({ integrationsPath: fileURLToPath(new URL('../', ROOT)), hardware: { bluetooth } });
  onTestFinished(core.close);
  return { bluetooth, coyote, core };
}

async function configure(core: TestCore) {
  // The search of the flow lasts for seconds.
  await core.discover('dglab_coyote');
  const [item] = core.server.discovery.list();
  return core.configure('dglab_coyote', [{}], item!.id);
}

const isAvailable = (core: TestCore, expected = true) =>
  vi.waitFor(() => expect(core.state('coyote').available).toBe(expected), 5_000);

async function startConnected(add: (bluetooth: FakeBluetooth) => FakeCoyote) {
  const context = await start(add);
  expect(await configure(context.core)).toMatchObject({ type: 'created' });
  await isAvailable(context.core);
  return context;
}

describe('Setting up a Coyote', () => {
  it.each([
    { add: addCoyote3, model: 'Coyote 3.0', battery: 80, points: 4 },
    { add: addCoyote2, model: 'Coyote 2.0', battery: 60, points: 1 },
  ])('recognises a $model', async ({ add, model, battery, points }) => {
    const { core } = await startConnected(add);
    const device = core.server.devices.list()[0]!;
    expect(device.descriptor.info).toMatchObject({ manufacturer: 'DG-LAB', model });
    expect(device.descriptor.capabilities.find(({ key }) => key === 'pulse_b')).toMatchObject({
      pattern: { pointsPerFrame: points },
    });
    expect(core.state('coyote')).toMatchObject({
      'attribute.battery': battery,
      'capability.channel_a': 0,
      'capability.waveform_a': 'steady',
      'capability.frequency_a': 100,
      'capability.pulse_a': 0,
      'limit.channel_a.max': 50,
      'limit.channel_a.maxRise': 20,
    });
  });

  it('claims nothing else of the same maker, nor of the same service', async () => {
    const { core } = await start((bluetooth) => {
      bluetooth.add({ id: '01', name: '47L120100', services: ['180c'] });
      return addCoyote3(bluetooth);
    });
    expect((await core.discover('dglab_coyote')).map(({ name }) => name)).toEqual(['47L121000']);
  });

  it('finds a 3.0 that announces no name, as a real one does, by the number of its maker', async () => {
    const { core } = await start((bluetooth) =>
      addCoyote3(bluetooth, { name: undefined, manufacturer: { id: 0x3765, data: new Uint8Array([0xd7, 0xdb]) } }),
    );
    expect(await core.discover('dglab_coyote')).toHaveLength(1);
    expect(await configure(core)).toMatchObject({ type: 'created', entry: { record: { title: 'Coyote 3.0' } } });
  });

  it('writes nothing before the entry exists, and refuses what is not one', async () => {
    const { core, coyote } = await start((bluetooth) => addCoyote3(bluetooth, { characteristics: [] }));
    expect(await configure(core)).toMatchObject({ type: 'aborted', reason: 'not_supported' });
    expect(coyote.peripheral.writes).toEqual([]);
    expect(coyote.peripheral.isConnected).toBe(false);
  });

  it('has every text in French and German', async () => {
    const { bluetooth, core } = await start(addCoyote3);
    const { default: integration } = await import('../src/index.ts');
    const steps: FlowResult[] = [];
    const found = [{ source: 'bluetooth', key: 'c0ffee000003', name: '47L121000', properties: {} }];
    found.push({ ...found[0]!, key: 'c0ffee000002', name: 'D-LAB ESTIM01' });
    const log = { debug() {}, info() {}, warn() {}, error() {} };
    const flowWith = (items: typeof found, discovered?: (typeof found)[number]) =>
      integration.createFlow({
        discovered,
        entries: [],
        log,
        signal: new AbortController().signal,
        bluetooth,
        get serial(): never {
          throw new Error('not declared');
        },
        discover: async () => items,
      });
    steps.push(await flowWith([]).start(), await flowWith(found).start());
    for (const item of found) steps.push(await flowWith([], item).start());
    bluetooth.add({ id: '99', name: '47L121000' });
    steps.push(await flowWith(found).submit('device', { device: '99' }));
    expect(await flowWith(found).submit('device', { device: 'c0ffee000003' })).toMatchObject({
      type: 'create',
      data: { id: 'c0ffee000003', generation: 3 },
    });
    expect(steps.map(({ type }) => type)).toEqual(['form', 'form', 'form', 'form', 'abort']);

    const texts = textsOf(
      readJson('manifest.json') as IntegrationManifest,
      describeCoyote({ id: '1', generation: 2 }),
      describeCoyote({ id: '1', generation: 3 }),
      ...steps,
    );
    for (const language of ['fr', 'de']) {
      const translations = readJson(`translations/${language}.json`) as Record<string, string>;
      const isTranslated = (text: string) =>
        text.replace(/ [AB]$/, ' {letter}').replace(/\(\w{4}\)/, '({id})') in translations;
      expect(texts.filter((text) => !isTranslated(text)), language).toEqual([]);
      if (language === 'fr') expect(Object.values(translations).filter((text) => / [:?]/.test(text))).toEqual([]);
    }
    expect(core.deviceIds()).toEqual([]);
  });
});

describe('Driving a Coyote', () => {
  it('sets the soft limits, then 0, before anything else', async () => {
    const { coyote } = await startConnected(addCoyote3);
    const all = coyote.peripheral.writes.map(({ data }) => data.toString('hex'));
    expect(all).toEqual(['bf3232a0a00000', `b01f0000${SILENT}${SILENT}`]);
  });

  it('prepares a 2.0', async () => {
    const { coyote } = await startConnected((bluetooth) => {
      const coyote = addCoyote2(bluetooth);
      coyote.turnWheel('b', 40);
      return coyote;
    });
    expect(coyote.peripheral.writes.map(({ data }) => data.toString('hex')).slice(0, 2)).toEqual(['0ad007', '000000']);
    expect(coyote.strengths).toEqual({ a: 0, b: 0 });
  });

  it('raises the strength progressively, and holds a lower limit of the user', async () => {
    const { core, coyote } = await startConnected(addCoyote3);
    expect(await core.send('coyote', 'channel_a', 6)).toMatchObject({ delivery: 'ramping' });
    await vi.waitFor(() => expect(core.state('coyote')['capability.channel_a']).toBe(6), 3_000);
    core.server.devices.setLimit('coyote', { capability: 'channel_a', max: 3, maxRise: null });
    await vi.waitFor(() => expect(coyote.strengths.a).toBe(3), 1_000);
  });

  it('starts at a quarter of its range, and gives a 3.0 the limits in force each time they change', async () => {
    const { core, coyote } = await startConnected(addCoyote3);
    const { devices } = core.server;
    expect(devices.get('coyote').userLimits).toEqual([
      { capability: 'channel_a', max: 50, maxRise: null },
      { capability: 'channel_b', max: 50, maxRise: null },
    ]);
    const softLimits = () =>
      coyote.peripheral.writes.map(({ data }) => data.toString('hex')).filter((data) => data.startsWith('bf'));
    devices.setLimit('coyote', { capability: 'channel_a', max: 120, maxRise: null });
    devices.setLimit('coyote', { capability: 'channel_a', max: 120, maxRise: 5 });
    devices.setLimit('coyote', { capability: 'channel_b', max: null, maxRise: null });
    await vi.waitFor(() => expect(softLimits().slice(1)).toEqual(['bf7832a0a00000', 'bf78c8a0a00000']));

    // A new link is given them at once, and nothing above the lower one passes.
    devices.setLimit('coyote', { capability: 'channel_b', max: 10, maxRise: null });
    coyote.peripheral.lose();
    await isAvailable(core, false);
    await isAvailable(core);
    expect(softLimits().at(-1)).toBe('bf780aa0a00000');
    expect(await core.send('coyote', 'channel_b', 200)).toMatchObject({ applied: 10, limited: true });
  });

  it('believes the device when a wheel turned during a rise', async () => {
    const { core, coyote } = await startConnected(addCoyote3);
    await core.send('coyote', 'channel_a', 40);
    await vi.waitFor(() => expect(Number(core.state('coyote')['capability.channel_a'])).toBeGreaterThan(3), 2_000);
    coyote.turnWheel('a', 1);
    await vi.waitFor(() => expect(core.state('coyote')['capability.channel_a']).toBe(1), { timeout: 1_000, interval: 1 });
  });

  it('plays a pattern of the server, then stops everything', async () => {
    const { core, coyote } = await startConnected(addCoyote3);
    await core.send('coyote', 'channel_a', 2);
    await vi.waitFor(() => expect(coyote.strengths.a).toBe(2), 1_000);
    const written = record(coyote);
    const points = [
      { atMs: 0, value: 80, with: { frequency_a: 50 } },
      { atMs: 25, value: 0, with: { frequency_a: 50 } },
    ];
    await core.play('coyote', 'pulse_a', { points, durationMs: 50, loop: true, interpolation: 'step' });
    await vi.waitFor(() => {
      expect(written().filter((frame) => frame === `b0000000${'14141414'}50005000${SILENT}`).length).toBeGreaterThan(3);
    }, 2_000);

    expect((await core.stop()).devices).toEqual([{ id: 'coyote', outcome: 'confirmed', kept: [] }]);
    const count = written().length;
    expect(written().at(-1)).toMatch(new RegExp(`^b0.f0000${SILENT}${SILENT}$`));
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(written()).toHaveLength(count);
  });

  it.each([addCoyote3, addCoyote2])('comes back at 0 after a lost link', async (add) => {
    const { core, coyote } = await startConnected(add);
    await core.send('coyote', 'channel_a', 2);
    await vi.waitFor(() => expect(coyote.strengths.a).toBe(2), 1_000);
    coyote.peripheral.lose();
    await isAvailable(core, false);
    // It keeps its strength meanwhile.
    expect(coyote.strengths.a).toBe(2);
    await isAvailable(core);
    expect(coyote.strengths.a).toBe(0);
    expect(core.state('coyote')).toMatchObject({ 'capability.channel_a': 0 });
    const written = record(coyote);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(written()).toEqual([]);
  });

  it.each([
    { when: 'the server has stopped', end: (core: TestCore) => core.server.app.close() },
    {
      when: 'the integration is disabled',
      end: (core: TestCore) => core.server.integrations.setEnabled('dglab_coyote', false),
    },
  ])('is at 0 once $when', async ({ end }) => {
    const { core, coyote } = await startConnected(addCoyote3);
    await core.send('coyote', 'channel_b', 2);
    await vi.waitFor(() => expect(coyote.strengths.b).toBe(2), 1_000);
    await end(core);
    expect(coyote.strengths).toEqual({ a: 0, b: 0 });
    expect(coyote.peripheral.isConnected).toBe(false);
  });

  it('reports its battery', async () => {
    const { core, coyote } = await startConnected(addCoyote3);
    coyote.peripheral.notify('180a', '1500', Uint8Array.of(79));
    await vi.waitFor(() => expect(core.state('coyote')['attribute.battery']).toBe(79));
  });
});
