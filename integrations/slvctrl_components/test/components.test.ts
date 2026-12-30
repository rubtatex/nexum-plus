import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FlowResult, IntegrationManifest, SerialPortInfo } from '@nexumplus/sdk';
import { FakeSerial, textsOf } from '@nexumplus/sdk/testing';
import { startTestCore } from '@nexumplus/core/testing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { FakeComponent, type FakeComponentOptions } from './fake-component.ts';

const ROOT = new URL('../', import.meta.url);
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, ROOT), 'utf8')) as unknown;
const PATH = '/dev/ttyACM0';
const ID = 'slvctrl_components';
const LONG = { timeout: 9_000 };

const PUMP: FakeComponentOptions = {
  generation: 'v1',
  type: 'pump',
  attributes: {
    pressure: 'ro[float]',
    connected: 'ro[bool]',
    airFlow: 'rw[int(0..100)]',
    valve: 'rw[bool]',
    preset: 'rw[str(soft|hard)]',
    buzzer: 'wo[bool]',
  },
  values: { pressure: '1.5', connected: '1', airFlow: '20', valve: '0', preset: 'soft' },
};
const TWISTER: FakeComponentOptions = {
  generation: 'legacy',
  type: 'twister',
  attributes: { speed: 'rw[5-60]', direction: 'rw[left|right]', turns: 'ro[int]' },
  values: { speed: '5', direction: 'left', turns: '12' },
};

async function start(options: FakeComponentOptions, usb: Partial<SerialPortInfo> = {}) {
  const component = new FakeComponent(options);
  const serial = new FakeSerial();
  const port = serial.plug({ path: PATH, ...usb }, component.peer);
  const core = await startTestCore({ integrationsPath: fileURLToPath(new URL('../', ROOT)), hardware: { serial } });
  let isClosed = false;
  const close = async () => {
    if (!isClosed) await core.close();
    isClosed = true;
  };
  onTestFinished(close);
  return { component, serial, port, core, close, state: () => core.state(options.type) };
}

async function startReady(options: FakeComponentOptions) {
  const setup = await start(options);
  expect(await setup.core.configure(ID, [{ port: PATH }])).toMatchObject({ type: 'created' });
  await vi.waitFor(() => expect(setup.state().available).toBe(true), LONG);
  return setup;
}

const reach = (state: () => Record<string, unknown>, values: Record<string, unknown>) =>
  vi.waitFor(() => expect(state()).toMatchObject(values), LONG);

describe('The flow', () => {
  it('only asks what the component is', async () => {
    const { component, core, port } = await start(PUMP);
    component.deafFor = 2;
    const seen = component.received;
    const view = await core.configure(ID, [{ port: PATH }]);
    expect(view).toMatchObject({ type: 'created', entry: { record: { title: 'pump' } } });
    expect(port.settings).toMatchObject({ baudRate: 9_600 });
    expect(seen.slice(0, 3)).toEqual(['clear', 'introduce', 'attributes']);
  });

  it('waits until an Arduino board has restarted', async () => {
    const { component, core, port } = await start(PUMP, { vendorId: '2341', productId: '0043' });
    const configured = core.configure(ID, [{ port: PATH }]);
    await vi.waitFor(() => expect(port.isOpen).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(port.written).toEqual([]);
    port.send(Uint8Array.of(0x07));
    expect(await configured).toMatchObject({ type: 'created' });
    expect(component.received[0]).toBe('clear');
  });

  it('says when nothing answers', async () => {
    const { component, core } = await start(PUMP);
    component.isOn = false;
    expect(await core.configure(ID, [{ port: PATH }])).toMatchObject({
      errors: [{ code: 'no_answer' }],
      fields: [{ options: [{ value: PATH }] }],
    });
  }, 10_000);

  it.each([
    ['another protocol', () => 'ERROR'],
    ['an incomplete introduction', (line: string) => (line === 'introduce' ? 'introduce;pump' : undefined)],
    ['no list of attributes', (line: string) => (line === 'attributes' ? null : undefined)],
    ['a refusal', (line: string) => (line === 'attributes' ? 'attributes;;status:error,reason:no' : undefined)],
  ])('refuses %s', async (_name, override) => {
    const { component, core } = await start(PUMP);
    component.override = override;
    expect(await core.configure(ID, [{ port: PATH }])).toMatchObject({ errors: [{ code: 'not_a_component' }] });
    expect(core.deviceIds()).toEqual([]);
  });

  it('gives up without a free port', async () => {
    const { core, serial } = await start(PUMP);
    serial.unplug(PATH);
    expect(await core.configure(ID)).toMatchObject({ type: 'aborted', reason: 'no_port' });
  });
});

describe('A v1 component', () => {
  it('shows what it has, and only what nobody can read is made safe', async () => {
    const { component, state } = await startReady(PUMP);
    await reach(state, {
      'attribute.pressure': 1.5,
      'attribute.connected': true,
      'capability.air_flow': 20,
      'capability.valve': false,
      'capability.preset': 'soft',
      'capability.buzzer': false,
    });
    expect(component.sets).toEqual(['set buzzer 0']);
  });

  it('is driven, and refuses in its own words', async () => {
    const { component, core, state } = await startReady(PUMP);
    expect(await core.send('pump', 'valve', true)).toMatchObject({ delivery: 'confirmed' });
    expect(await core.send('pump', 'preset', 'hard')).toMatchObject({ delivery: 'confirmed' });
    expect(component.sets.slice(-2)).toEqual(['set valve 1', 'set preset hard']);
    component.override = (line) => (line.startsWith('set') ? `${line};;status:error,reason:jammed` : undefined);
    await expect(core.send('pump', 'valve', false)).rejects.toMatchObject({
      code: 'command_refused',
      message: 'The component refused: jammed',
      refusal: { integration: ID, code: 'refused' },
    });
    expect(state()).toMatchObject({ available: true, 'capability.valve': true });
  });

  it('shows the value it says it took', async () => {
    const { component, core, state } = await startReady(PUMP);
    component.override = (line) => (line === 'set airFlow 25' ? `${line};value:22;status:ok` : undefined);
    await core.send('pump', 'air_flow', 25);
    await reach(state, { 'capability.air_flow': 22 });
  });

  it('does not take the answer to something else for its own', async () => {
    const { component, core } = await startReady(PUMP);
    component.override = (line) => (line.startsWith('set') ? 'set valve 0;value:0;status:ok' : undefined);
    await expect(core.send('pump', 'valve', true)).rejects.toThrow();
  });

  it('stops everything that has a safe value', async () => {
    const { component, core, state } = await startReady(PUMP);
    await core.send('pump', 'valve', true);
    component.received.length = 0;
    expect((await core.stop()).devices).toMatchObject([{ id: 'pump', outcome: 'confirmed' }]);
    expect(component.sets).toEqual(['set airFlow 0', 'set valve 0', 'set buzzer 0']);
    expect(state()).toMatchObject({ 'capability.air_flow': 0, 'capability.preset': 'soft' });
  });

  it('is not reported as stopped when it refuses or is silent', async () => {
    const { component, core } = await startReady(PUMP);
    component.override = (line) => (line.startsWith('set airFlow') ? `${line};;status:error` : undefined);
    expect((await core.stop()).devices).toMatchObject([{ outcome: 'not_sent' }]);
    // The others were brought to safety all the same.
    expect(component.values.get('valve')).toBe('0');
    expect(component.sets).toContain('set buzzer 0');
  });

  it('is read only while someone looks', async () => {
    const { component, core, state } = await startReady(PUMP);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const count = component.received.length;
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(component.received).toHaveLength(count);
    component.values.set('pressure', '2.25').set('airFlow', '30');
    const end = core.watch('pump');
    await reach(state, { 'attribute.pressure': 2.25, 'capability.air_flow': 30 });
    component.values.set('pressure', '3');
    await reach(state, { 'attribute.pressure': 3 });
    end();
  });

  it('becomes unavailable when it no longer answers, then comes back as it is', async () => {
    const { component, core, state } = await startReady(PUMP);
    const end = core.watch('pump');
    await core.send('pump', 'valve', true);
    component.isOn = false;
    await reach(state, { available: false });
    component.received.length = 0;
    component.values.set('valve', '0').set('airFlow', '0');
    component.isOn = true;
    await reach(state, { available: true, 'capability.valve': false, 'capability.air_flow': 0 });
    expect(component.sets.filter((line) => line !== 'set buzzer 0')).toEqual([]);
    end();
  }, 15_000);

  it('follows its cable, and a new firmware', async () => {
    const { component, core, serial, state } = await startReady(PUMP);
    serial.unplug(PATH);
    await reach(state, { available: false });
    await expect(core.send('pump', 'valve', true)).rejects.toThrow();
    const updated = new FakeComponent({
      ...PUMP,
      attributes: { ...PUMP.attributes, airFlow: 'rw[int(0..40)]' },
      values: Object.fromEntries(component.values),
    });
    serial.plug({ path: PATH }, updated.peer);
    await reach(state, { available: true, 'limit.air_flow.max': 40 });
  }, 15_000);

  it('is not mistaken for another one on the same port', async () => {
    const { serial, state } = await startReady(PUMP);
    serial.unplug(PATH);
    const other = new FakeComponent(TWISTER);
    serial.plug({ path: PATH }, other.peer);
    await vi.waitFor(() => expect(other.received).toContain('attributes'), LONG);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(state().available).toBe(false);
    expect(other.sets).toEqual([]);
  }, 15_000);

  it('is left at its safe values', async () => {
    const { component, core, close } = await startReady(PUMP);
    await core.send('pump', 'valve', true);
    await close();
    expect(Object.fromEntries(component.values)).toMatchObject({ valve: '0', airFlow: '0' });
  });
});

describe('A legacy component', () => {
  it('is driven with its own syntax, and stops at its lowest value', async () => {
    const { component, core, state } = await startReady(TWISTER);
    expect(state()).toMatchObject({
      'capability.speed': 5,
      'capability.direction': 'left',
      'attribute.turns': 12,
    });
    await core.send('twister', 'direction', 'right');
    await core.send('twister', 'speed', 6);
    await reach(state, { 'capability.speed': 6 });
    expect(component.sets).toEqual(['set-direction right', 'set-speed 6']);
    await core.stop();
    expect(component.sets.at(-1)).toBe('set-speed 5');
  });

  it('stops as whoever knows it decided', async () => {
    const { component, core } = await startReady(TWISTER);
    core.server.devices.adjust('twister', { capability: 'speed', safeValue: null });
    core.server.devices.adjust('twister', { capability: 'direction', safeValue: 'right', sensitivity: 'low' });
    expect((await core.stop()).devices).toMatchObject([{ outcome: 'confirmed' }]);
    expect(component.sets).toEqual(['set-direction right']);
  });

  it('may leave out the result of its answers', async () => {
    const setup = await start(TWISTER);
    setup.component.override = (line) => (line.startsWith('set-') ? `${line};${line.split(' ')[1]}` : undefined);
    await setup.core.configure(ID, [{ port: PATH }]);
    await reach(setup.state, { available: true });
    expect(await setup.core.send('twister', 'direction', 'right')).toMatchObject({ delivery: 'confirmed' });
  });

  it('is not said to be stopped when there is nothing to stop it with', async () => {
    const { core } = await startReady({ ...TWISTER, attributes: { direction: 'rw[left|right]' } });
    expect((await core.stop()).devices).toMatchObject([{ outcome: 'unconfirmed' }]);
  });
});

it('Every text is in French and German', async () => {
  const { component, core } = await start(PUMP);
  const steps: unknown[] = [await core.configure(ID)];
  component.isOn = false;
  steps.push(await core.configure(ID, [{ port: PATH }]));
  component.isOn = true;
  component.override = () => 'hello';
  steps.push(await core.configure(ID, [{ port: PATH }]));
  steps.push({ type: 'abort', reason: 'no_port', message: 'No free serial port' });

  // What a component says of itself is shown as it comes: nothing else in the description is a text.
  const texts = textsOf(readJson('manifest.json') as IntegrationManifest, ...(steps as FlowResult[]));
  const fixed = texts.filter((text) => text !== PATH);
  expect(fixed).toHaveLength(7);
  for (const language of ['fr', 'de']) {
    const translations = readJson(`translations/${language}.json`) as Record<string, string>;
    expect(fixed.filter((text) => !(text in translations)), language).toEqual([]);
  }
  const french = Object.values(readJson('translations/fr.json') as Record<string, string>);
  expect(french.filter((text) => /[^\u00a0][?:]/.test(text))).toEqual([]);
}, 15_000);
