import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { FlowContext, FlowResult, IntegrationManifest } from '@nexumplus/sdk';
import { textsOf } from '@nexumplus/sdk/testing';
import { startTestCore } from '@nexumplus/core/testing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { describeServer, describeToy, NAMES } from '../src/descriptors.ts';
import { parseAddress, parseEntry } from '../src/entry.ts';
import { ButtplugFlow } from '../src/flow.ts';
import { recognise, type KnownToy } from '../src/identity.ts';
import { SPEC_V3 } from '../src/spec-v3.ts';
import type { Toy, ToyOutput } from '../src/toy.ts';
import { startIntiface, type FakeOptions } from './fake-intiface.ts';

const ROOT = new URL('../', import.meta.url);
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, ROOT), 'utf8')) as unknown;

type Hardware = NonNullable<Parameters<typeof startTestCore>[0]['hardware']>;
type MdnsSocket = Awaited<ReturnType<NonNullable<Hardware['mdns']>>>;
type Listener = (packet: { answers: MdnsRecord[]; additionals: MdnsRecord[] }) => void;
type MdnsRecord = { name: string; type: string; data?: unknown };

/** A network where one service of that type answers. */
class FakeNetwork implements MdnsSocket {
  readonly #records: MdnsRecord[];
  readonly #type: string;
  #onResponse: Listener | undefined;

  constructor(type: string, name: string, port: number) {
    this.#type = `${type}.local`;
    this.#records = [
      { name: this.#type, type: 'PTR', data: `${name}.${this.#type}` },
      { name: `${name}.${this.#type}`, type: 'SRV', data: { target: 'pc.local', port } },
      { name: 'pc.local', type: 'A', data: '127.0.0.1' },
    ];
  }

  on(event: string, listener: unknown): void {
    if (event === 'response') this.#onResponse = listener as Listener;
  }

  query(questions: { name: string }[]): void {
    if (questions.some(({ name }) => name === this.#type)) this.#onResponse?.({ answers: this.#records, additionals: [] });
  }

  destroy(): void {
    this.#onResponse = undefined;
  }
}

async function startCore(hardware: Hardware = {}) {
  const core = await startTestCore({ integrationsPath: fileURLToPath(new URL('../', ROOT)), hardware });
  let isClosed = false;
  const close = async () => {
    if (!isClosed) await core.close();
    isClosed = true;
  };
  onTestFinished(close);
  return { ...core, close };
}

async function startFake(options: FakeOptions) {
  const intiface = await startIntiface(options);
  onTestFinished(intiface.close);
  return intiface;
}

async function start(options: FakeOptions, devices: Record<string, unknown>[] = [], search = false) {
  const intiface = await startFake(options);
  intiface.setDevices(devices);
  const core = await startCore();
  const view = await core.configure('buttplug', [{ address: intiface.address, search }]);
  expect(view.type).toBe('created');
  await vi.waitFor(() => expect(core.state('intiface')).toMatchObject({ available: true, 'attribute.toys': devices.length }), 5_000);
  return { core, intiface };
}

const available = (core: { state: (id: string) => Record<string, unknown> }, id: string, value = true) =>
  vi.waitFor(() => expect(core.state(id).available).toBe(value), 5_000);

const feature = (FeatureIndex: number, details: object, FeatureDescription = '') => ({
  FeatureIndex,
  FeatureDescription,
  ...details,
});
const toyV4 = (DeviceIndex: number, DeviceName: string, features: { FeatureIndex: number }[], more = {}) => ({
  DeviceIndex,
  DeviceName,
  DeviceMessageTimingGap: 0,
  DeviceFeatures: Object.fromEntries(features.map((one) => [String(one.FeatureIndex), one])),
  ...more,
});
const vibrator = (index: number, name = 'Test Vibrator', more = {}) =>
  toyV4(index, name, [feature(0, { Output: { Vibrate: { Value: [0, 20] } } })], more);

const EVERYTHING = toyV4(3, 'Everything', [
  feature(0, { Output: { Vibrate: { Value: [0, 20] } } }, 'Clitoral Stimulator'),
  feature(1, { Output: { Vibrate: { Value: [0, 1] } } }),
  feature(2, { Output: { Rotate: { Value: [-10, 10] } } }),
  feature(3, { Output: { Oscillate: { Value: [0, 100] } } }),
  feature(4, { Output: { Constrict: { Value: [0, 3] } } }),
  feature(5, { Output: { HwPositionWithDuration: { Value: [0, 100], Duration: [0, 100_000] }, Position: { Value: [0, 100] } } }),
  feature(6, { Output: { Position: { Value: [0, 50] } } }),
  feature(7, { Output: { Temperature: { Value: [-2, 5] }, Led: { Value: [0, 1] } } }),
  feature(8, { Output: { Spray: { Value: [0, 5] }, Teleport: { Value: [0, 5] } } }),
  feature(9, { Input: { Battery: { Value: [[0, 100]], Command: ['Read'] } } }),
  feature(10, { Input: { Pressure: { Value: [0, 4_000], Command: ['Subscribe'] }, Rssi: { Value: [[-100, -10]], Command: ['Read'] } } }),
  feature(11, { Input: { Button: { Value: [[0, 1]], Command: ['Subscribe'] } } }),
]);

const OLD_TOY = {
  DeviceIndex: 2,
  DeviceName: 'Old toy',
  DeviceMessageTimingGap: 100,
  DeviceMessages: {
    ScalarCmd: [
      { StepCount: 25, FeatureDescriptor: 'N/A', ActuatorType: 'Vibrate' },
      { StepCount: 4, FeatureDescriptor: '', ActuatorType: 'Inflate' },
      { StepCount: 1, FeatureDescriptor: '', ActuatorType: 'Vibrate' },
    ],
    RotateCmd: [{ StepCount: 20, FeatureDescriptor: '', ActuatorType: 'Rotate' }],
    LinearCmd: [{ StepCount: 100, FeatureDescriptor: 'Stroker', ActuatorType: 'Linear' }],
    SensorReadCmd: [{ FeatureDescriptor: '', SensorType: 'Battery', SensorRange: [[0, 100]] }],
    SensorSubscribeCmd: [{ FeatureDescriptor: '', SensorType: 'Pressure', SensorRange: [[0, 10], [0, 20]] }],
    StopDeviceCmd: {},
  },
};

describe('The Buttplug integration', () => {
  it('has every text in French and German', async () => {
    const intiface = await startFake({ version: 4, answer: () => ['Error', { ErrorMessage: 'no', ErrorCode: 1 }] });
    const core = await startCore();
    const steps: FlowResult[] = [];
    for (const address of ['http://nowhere', intiface.address]) {
      const view = await core.configure('buttplug', [{ address, search: true }]);
      if (view.type === 'form') steps.push(view);
    }
    expect(steps).toHaveLength(2);
    const messages = ['This is not a Buttplug server', 'This server is already added'];
    const toy = SPEC_V3.parseList({ Devices: [OLD_TOY] })[0]!;
    const { descriptor } = describeToy('', { ...toy, outputs: toy.outputs.map((one) => ({ ...one, description: '' })) }, knownToy(1));
    const manifest = readJson('manifest.json') as IntegrationManifest;
    const texts = [...textsOf(manifest, describeServer(''), descriptor, ...steps), ...NAMES, ...messages];
    for (const language of ['fr', 'de']) {
      const translations = readJson(`translations/${language}.json`) as Record<string, string>;
      const isTranslated = (text: string) => text.replace(/ \d+$/, ' {number}') in translations;
      expect(texts.filter((text) => !isTranslated(text)), language).toEqual([]);
      expect(NAMES.filter((name) => !(`${name} {number}` in translations))).toEqual([]);
    }
  });

  it('understands addresses however they are typed', () => {
    expect(parseAddress('ws://localhost:12345/')).toBe('ws://127.0.0.1:12345');
    expect(parseAddress(' 192.168.1.20 ')).toBe('ws://192.168.1.20:12345');
    expect(parseAddress('pc.local:80')).toBe('ws://pc.local:80');
    expect(parseAddress('wss://toys.example/path')).toBe('wss://toys.example:443/path');
    expect(parseAddress('[::1]')).toBe('ws://[::1]:12345');
    for (const text of ['http://pc', 'ws://', 'a b', 'ws://user:secret@pc', '']) expect(parseAddress(text)).toBeUndefined();
    for (const text of ['192.168.1.20', 'wss://toys.example/path', '[::1]']) {
      const address = parseAddress(text)!;
      expect(parseAddress(address)).toBe(address);
    }
    expect(() => parseEntry({ address: 'http://pc', toys: [] })).toThrow();
  });
});

describe('The handshake', () => {
  const errorsOf = async (address: string) => {
    const core = await startCore();
    const view = await core.configure('buttplug', [{ address, search: false }]);
    return view.type === 'form' ? view.errors.map(({ code }) => code) : view.type;
  };

  it('agrees on version 4, and on version 3 with an older server', async () => {
    const recent = await start({ version: 4 });
    expect(recent.intiface.received[0]).toEqual([
      'RequestServerInfo',
      { ClientName: 'Nexum+', ProtocolVersionMajor: 4, ProtocolVersionMinor: 0 },
    ]);
    const old = await start({ version: 3 });
    expect(old.intiface.named('RequestServerInfo')[1]).toEqual([
      'RequestServerInfo',
      { ClientName: 'Nexum+', MessageVersion: 3 },
    ]);
  });

  it('says that nothing listens', async () => {
    const intiface = await startIntiface({ version: 4 });
    await intiface.close();
    expect(await errorsOf(intiface.address)).toEqual(['unreachable']);
  });

  it('says that it is not a Buttplug server', async () => {
    const web = createServer((_request, response) => response.end('hello')).listen(0, '127.0.0.1');
    onTestFinished(() => void web.close());
    await new Promise((resolve) => web.once('listening', resolve));
    expect(await errorsOf(`ws://127.0.0.1:${(web.address() as AddressInfo).port}`)).toEqual(['not_buttplug']);

    const other = await startFake({ version: 4, answer: () => ['Welcome', {}] });
    expect(await errorsOf(other.address)).toEqual(['not_buttplug']);
  });

  it('says that every version is refused', async () => {
    const intiface = await startFake({ version: 4, answer: () => ['Error', { ErrorMessage: 'no', ErrorCode: 1 }] });
    expect(await errorsOf(intiface.address)).toEqual(['version_refused']);
    expect(intiface.connections).toBe(2);
  });

  it('refuses the same server twice, without disturbing it', async () => {
    const { core, intiface } = await start({ version: 4 });
    const { connections } = intiface;
    const view = await core.configure('buttplug', [{ address: intiface.address.replace('127.0.0.1', 'localhost'), search: false }]);
    expect(view).toMatchObject({ type: 'form', errors: [{ code: 'already_configured' }] });
    expect(intiface.connections).toBe(connections);
  });

  it('prefers an address that this machine is sure to understand', () => {
    const properties = { type: '_intiface_engine._tcp', host: 'pc.local', port: 12_345, addresses: ['fe80::1', '192.168.1.9'] };
    const discovered = { source: 'mdns', key: 'pc', name: 'Intiface ABC', properties };
    const flow = new ButtplugFlow({ discovered } as unknown as FlowContext);
    expect(flow.start()).toMatchObject({ fields: [{ key: 'address', default: 'ws://192.168.1.9:12345' }, { key: 'search' }] });
  });

  it('is proposed when Intiface announces itself on the network', async () => {
    const intiface = await startFake({ version: 4 });
    const type = '_intiface_engine._tcp';
    const core = await startCore({ mdns: async () => new FakeNetwork(type, 'Intiface ABC', intiface.port) });
    const items = () => core.server.discovery.list();
    onTestFinished(core.server.state.subscribe('discovery', () => {}).unsubscribe);
    await vi.waitFor(() => expect(items()).toHaveLength(1));
    const [{ id, name, claims, status }] = items() as [ReturnType<typeof items>[number]];
    expect({ name, status, claims: claims.map(({ integration }) => integration) }).toEqual({
      name: 'Intiface ABC',
      status: 'new',
      claims: ['buttplug'],
    });
    const view = await core.configure('buttplug', [], id);
    expect(view).toMatchObject({ type: 'form', fields: [{ key: 'address', default: intiface.address }, { key: 'search' }] });
    if (view.type !== 'form') return;
    const created = await core.server.flows.submit(view.id, view.step, { address: intiface.address, search: false });
    expect(created.type).toBe('created');
    await available(core, 'intiface');
    expect(items()[0]!.status).toBe('configured');
  });
});

describe('Toys', () => {
  it('become devices with everything they have', async () => {
    const { core } = await start({ version: 4 }, [EVERYTHING]);
    const { descriptor } = core.server.devices.get('everything');
    expect(descriptor.capabilities.map(({ key, name, kind, sensitivity }) => [key, name, kind, sensitivity])).toEqual([
      ['vibrate', 'Clitoral Stimulator', 'level', 'low'],
      ['vibrate_2', 'Vibration 2', 'toggle', 'low'],
      ['rotate', 'Rotation', 'level', 'low'],
      ['oscillate', 'Oscillation', 'level', 'high'],
      ['constrict', 'Constriction', 'level', 'high'],
      ['stroke', 'Stroke', 'position', 'high'],
      ['position', 'Position', 'level', 'high'],
      ['temperature', 'Heat', 'level', 'critical'],
      ['light', 'Light', 'toggle', 'none'],
      ['spray', 'Spray', 'level', 'low'],
    ]);
    expect(descriptor.capabilities.find(({ key }) => key === 'constrict')).toMatchObject({
      max: 3,
      limits: { max: 3, maxRise: 1 },
      linkLoss: 'unknown',
    });
    expect(descriptor.capabilities.find(({ key }) => key === 'stroke')).toMatchObject({
      duration: { min: 100, max: 10_000, default: 1_000 },
      safeValue: null,
    });
    expect(descriptor.capabilities.find(({ key }) => key === 'position')).toMatchObject({ safeValue: null });
    // Nothing goes back by itself after a time.
    expect(descriptor.capabilities.filter(({ limits }) => limits?.maxActiveMs)).toEqual([]);
    expect(descriptor.attributes.map(({ key, kind }) => [key, kind])).toEqual([
      ['battery', 'number'],
      ['pressure', 'number'],
      ['signal', 'number'],
      ['button', 'boolean'],
    ]);
  });

  it('receive the exact commands of version 4', async () => {
    const { core, intiface } = await start({ version: 4 }, [EVERYTHING]);
    await available(core, 'everything');
    // What was unknown is first made safe.
    await vi.waitFor(() => expect(intiface.named('OutputCmd')).toHaveLength(8));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const driven = intiface.named('OutputCmd').flatMap(([, { Command }]) => Object.keys(Command as object));
    // But nothing moves to a place by itself.
    expect(driven.filter((type) => /position/i.test(type))).toEqual([]);
    expect(driven).toHaveLength(8);
    expect(core.state('everything')).toMatchObject({ 'capability.position': null, 'capability.stroke': null });
    intiface.received.length = 0;

    expect(await core.send('everything', 'vibrate', 7)).toMatchObject({ applied: 7, delivery: 'sent' });
    await core.send('everything', 'vibrate_2', true);
    await core.send('everything', 'rotate', -4);
    await core.send('everything', 'stroke', 85, 150);
    const command = (FeatureIndex: number, Command: object) => ['OutputCmd', { DeviceIndex: 3, FeatureIndex, Command }];
    expect(intiface.received).toEqual([
      command(0, { Vibrate: { Value: 7 } }),
      command(1, { Vibrate: { Value: 1 } }),
      command(2, { Rotate: { Value: -4 } }),
      command(5, { HwPositionWithDuration: { Value: 85, Duration: 150 } }),
    ]);
  });

  it('receive the exact commands of version 3', async () => {
    const { core, intiface } = await start({ version: 3 }, [OLD_TOY]);
    await available(core, 'old_toy');
    await vi.waitFor(() => expect(intiface.named('ScalarCmd', 'RotateCmd')).toHaveLength(4));
    await new Promise((resolve) => setTimeout(resolve, 120));
    intiface.received.length = 0;

    await core.send('old_toy', 'vibrate', 5);
    await core.send('old_toy', 'vibrate_2', true);
    await core.send('old_toy', 'rotate', -10);
    await core.send('old_toy', 'stroke', 30, 500);
    const DeviceIndex = 2;
    expect(intiface.received).toEqual([
      ['ScalarCmd', { DeviceIndex, Scalars: [{ Index: 0, Scalar: 0.2, ActuatorType: 'Vibrate' }] }],
      ['ScalarCmd', { DeviceIndex, Scalars: [{ Index: 2, Scalar: 1, ActuatorType: 'Vibrate' }] }],
      ['RotateCmd', { DeviceIndex, Rotations: [{ Index: 0, Speed: 0.5, Clockwise: false }] }],
      ['LinearCmd', { DeviceIndex, Vectors: [{ Index: 0, Duration: 500, Position: 0.3 }] }],
    ]);
    const { descriptor } = core.server.devices.get('old_toy');
    expect(descriptor.minCommandIntervalMs).toBe(100);
    expect(descriptor.capabilities.find(({ key }) => key === 'inflate')).toMatchObject({ sensitivity: 'critical' });
    expect(descriptor.attributes.map(({ key }) => key)).toEqual(['battery', 'pressure', 'pressure_2']);
  });

  it('get the step that was asked in version 3, where the server rounds up', () => {
    const toy = { index: 0 } as Toy;
    for (let max = 1; max <= 255; max += 1) {
      const output: ToyOutput = { type: 'Vibrate', index: 0, description: '', min: 0, max, message: 'ScalarCmd' };
      for (let value = 0; value <= max; value += 1) {
        const [, { Scalars }] = SPEC_V3.drive(toy, output, value, 0);
        const scalar = (Scalars as { Scalar: number }[])[0]!.Scalar;
        expect(Math.ceil(scalar * max)).toBe(value);
        expect(scalar).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('refuse a command that Intiface refuses', async () => {
    const { core } = await start(
      { version: 4, answer: (name) => (name === 'OutputCmd' ? ['Error', { ErrorMessage: 'gone', ErrorCode: 4 }] : undefined) },
      [vibrator(0)],
    );
    await available(core, 'test_vibrator');
    await expect(core.send('test_vibrator', 'vibrate', 5)).rejects.toMatchObject({ code: 'delivery_failed' });
  });

  it('come and go, and stay the same devices', async () => {
    for (const version of [3, 4] as const) {
      const { core, intiface } = await start({ version });
      expect(core.deviceIds()).toEqual(['intiface']);
      const toy = version === 3 ? OLD_TOY : { ...EVERYTHING, DeviceName: 'Old toy' };
      intiface.setDevices([toy]);
      await available(core, 'old_toy');
      expect(core.state('intiface')).toMatchObject({ 'attribute.toys': 1 });

      intiface.setDevices([]);
      await available(core, 'old_toy', false);
      await expect(core.send('old_toy', 'vibrate', 5)).rejects.toMatchObject({ code: 'device_unavailable' });

      intiface.setDevices([{ ...toy, DeviceIndex: 9 }]);
      await vi.waitFor(() => expect(core.state('intiface')).toMatchObject({ 'attribute.toys': 1 }));
      // Another index while the server never restarted: another toy.
      expect(core.deviceIds()).toEqual(['intiface', 'old_toy', 'old_toy_2']);
    }
  });

  it('are found again when the server comes back, with other indexes', async () => {
    const { core, intiface } = await start({ version: 4 }, [vibrator(4), vibrator(5, 'Named', { DeviceDisplayName: 'Mine' })]);
    await available(core, 'test_vibrator');
    await available(core, 'mine');
    await intiface.close();
    await available(core, 'test_vibrator', false);
    await available(core, 'intiface', false);

    const again = await startFake({ version: 4, port: intiface.port });
    again.setDevices([vibrator(0, 'Named', { DeviceDisplayName: 'Mine' }), vibrator(1)]);
    await available(core, 'test_vibrator');
    await available(core, 'mine');
    expect(core.deviceIds()).toEqual(['intiface', 'test_vibrator', 'mine']);
    await core.send('test_vibrator', 'vibrate', 3);
    expect(again.received.at(-1)).toMatchObject(['OutputCmd', { DeviceIndex: 1 }]);
  });

  it('are read only while someone looks', async () => {
    const values: Record<string, number> = { Battery: 64, Rssi: -53 };
    const { core, intiface } = await start(
      {
        version: 4,
        answer: (name, { Type, Command, DeviceIndex, FeatureIndex }) =>
          name === 'InputCmd' && Command === 'Read'
            ? ['InputReading', { DeviceIndex, FeatureIndex, Reading: { [String(Type)]: { Value: values[String(Type)] } } }]
            : undefined,
      },
      [EVERYTHING],
    );
    await available(core, 'everything');
    expect(intiface.named('InputCmd')).toEqual([]);

    const unwatch = core.watch('everything');
    await vi.waitFor(() => expect(core.state('everything')).toMatchObject({ 'attribute.battery': 64, 'attribute.signal': -53 }));
    expect(intiface.named('InputCmd')).toEqual([
      ['InputCmd', { DeviceIndex: 3, FeatureIndex: 9, Type: 'Battery', Command: 'Read' }],
      ['InputCmd', { DeviceIndex: 3, FeatureIndex: 10, Type: 'Pressure', Command: 'Subscribe' }],
      ['InputCmd', { DeviceIndex: 3, FeatureIndex: 10, Type: 'Rssi', Command: 'Read' }],
      ['InputCmd', { DeviceIndex: 3, FeatureIndex: 11, Type: 'Button', Command: 'Subscribe' }],
    ]);
    intiface.send('InputReading', { Id: 0, DeviceIndex: 3, FeatureIndex: 10, Reading: { Pressure: { Value: 1_252 } } });
    intiface.send('InputReading', { Id: 0, DeviceIndex: 3, FeatureIndex: 11, Reading: { Button: { Value: 1 } } });
    await vi.waitFor(() => expect(core.state('everything')).toMatchObject({ 'attribute.pressure': 1_252, 'attribute.button': true }));

    unwatch();
    await vi.waitFor(() => expect(intiface.received.filter(([, { Command }]) => Command === 'Unsubscribe')).toHaveLength(2));
    const count = intiface.received.length;
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(intiface.received).toHaveLength(count);
  });

  it('are read in version 3', async () => {
    const { core, intiface } = await start(
      {
        version: 3,
        answer: (name, fields) => (name === 'SensorReadCmd' ? ['SensorReading', { ...fields, Data: [41] }] : undefined),
      },
      [OLD_TOY],
    );
    await available(core, 'old_toy');
    onTestFinished(core.watch('old_toy'));
    await vi.waitFor(() => expect(core.state('old_toy')).toMatchObject({ 'attribute.battery': 41 }));
    const sensor = { DeviceIndex: 2, SensorIndex: 0 };
    expect(intiface.named('SensorReadCmd', 'SensorSubscribeCmd')).toEqual([
      ['SensorReadCmd', { ...sensor, SensorType: 'Battery' }],
      ['SensorSubscribeCmd', { ...sensor, SensorType: 'Pressure' }],
    ]);
    intiface.send('SensorReading', { Id: 0, ...sensor, SensorType: 'Pressure', Data: [3, 17] });
    await vi.waitFor(() => expect(core.state('old_toy')).toMatchObject({ 'attribute.pressure': 3, 'attribute.pressure_2': 17 }));
  });
});

describe('Safety', () => {
  it('stops each toy with its own message', async () => {
    for (const [version, toy, id, expected] of [
      [4, EVERYTHING, 'everything', ['StopCmd', { DeviceIndex: 3, Inputs: false, Outputs: true }]],
      [3, OLD_TOY, 'old_toy', ['StopDeviceCmd', { DeviceIndex: 2 }]],
    ] as const) {
      const { core, intiface } = await start({ version }, [toy]);
      await available(core, id);
      await core.send(id, 'vibrate', 5);
      const { devices } = await core.stop();
      expect(devices).toContainEqual({ id, outcome: 'confirmed', kept: [] });
      expect(intiface.named('StopCmd', 'StopDeviceCmd')).toEqual([expected]);
      expect(core.state(id)).toMatchObject({ 'capability.vibrate': 0 });
    }
  });

  it('ends a move under way where it should be by then, since a stop leaves moves out', async () => {
    for (const [version, toy, id] of [[4, EVERYTHING, 'everything'], [3, OLD_TOY, 'old_toy']] as const) {
      const { core, intiface } = await start({ version }, [toy]);
      await available(core, id);
      await core.send(id, 'stroke', 0, 100);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await core.send(id, 'stroke', 100, 4_000);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      intiface.received.length = 0;
      const { devices } = await core.stop();
      // Whether the toy obeys is not known.
      expect(devices).toContainEqual({ id, outcome: 'unconfirmed', kept: [] });
      expect(intiface.received.map(([name]) => name)).toEqual(
        version === 4 ? ['OutputCmd', 'StopCmd'] : ['LinearCmd', 'StopDeviceCmd'],
      );
      const [, fields] = intiface.received[0]!;
      const move = (version === 4
        ? (fields.Command as Record<string, unknown>).HwPositionWithDuration
        : (fields.Vectors as unknown[])[0]) as { Value?: number; Position?: number; Duration: number };
      const place = move.Value ?? move.Position! * 100;
      expect(place).toBeGreaterThanOrEqual(24);
      expect(place).toBeLessThan(45);
      expect(move.Duration).toBe(100);
      expect(core.state(id)['capability.stroke']).toBeCloseTo(place);

      // Over: nothing is left to end.
      await new Promise((resolve) => setTimeout(resolve, 150));
      intiface.received.length = 0;
      await core.stop();
      expect(intiface.received).toHaveLength(1);
    }
  }, 15_000);

  it('does not guess where the first move started', async () => {
    const { core, intiface } = await start({ version: 4 }, [EVERYTHING]);
    await available(core, 'everything');
    await core.send('everything', 'stroke', 100, 4_000);
    await vi.waitFor(() => expect(intiface.named('OutputCmd')).toHaveLength(9));
    intiface.received.length = 0;
    const { devices } = await core.stop();
    expect(devices).toContainEqual({ id: 'everything', outcome: 'unconfirmed', kept: [] });
    expect(intiface.received.map(([name]) => name)).toEqual(['StopCmd']);
  });

  it('stops everything when the server shuts down', async () => {
    for (const [version, toy, id, expected] of [
      [4, EVERYTHING, 'everything', ['StopCmd', { Inputs: true, Outputs: true }]],
      [3, OLD_TOY, 'old_toy', ['StopAllDevices', {}]],
    ] as const) {
      const { core, intiface } = await start({ version }, [toy]);
      await available(core, id);
      await core.close();
      expect(intiface.received.at(-1)).toEqual(expected);
    }
  });

  it('answers in time a server that wants pings, and never pings another', async () => {
    const { core, intiface } = await start({ version: 4, maxPingTime: 90 });
    await vi.waitFor(() => expect(intiface.named('Ping').length).toBeGreaterThan(3));
    expect(core.state('intiface')).toMatchObject({ available: true });
    const quiet = await start({ version: 4 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(quiet.intiface.named('Ping')).toEqual([]);
  });

  it('searches only when asked, and not for ever', async () => {
    const { core, intiface } = await start({ version: 4 });
    expect(intiface.named('StartScanning', 'StopScanning')).toEqual([]);
    await core.send('intiface', 'search', undefined, 5_000);
    expect(intiface.named('StartScanning')).toHaveLength(1);
    await vi.waitFor(() => expect(core.state('intiface')).toMatchObject({ 'attribute.searching': true }));
    await vi.waitFor(() => expect(intiface.named('StopScanning')).toHaveLength(1), 6_000);
    expect(core.state('intiface')).toMatchObject({ 'attribute.searching': false });
  }, 10_000);

  it('searches once after the configuration, if asked', async () => {
    const { core, intiface } = await start({ version: 4 }, [], true);
    await vi.waitFor(() => expect(intiface.named('StartScanning')).toHaveLength(1));
    const [entry] = core.server.integrations.listEntries();
    await core.server.integrations.reloadEntry(entry!.record.id);
    await available(core, 'intiface');
    await vi.waitFor(() => expect(intiface.named('RequestDeviceList').length).toBeGreaterThan(1));
    expect(intiface.named('StartScanning')).toHaveLength(1);
  });
});

function knownToy(number: number, more: Partial<KnownToy> = {}): KnownToy {
  return { name: 'Toy', number, index: number, label: null, ...more };
}

describe('Recognising toys of the same model', () => {
  const toy = (index: number, label?: string): Toy => ({ index, name: 'Toy', label, gapMs: 0, outputs: [], sensors: [] });
  const numbersOf = (toys: Toy[], known: KnownToy[], seen: KnownToy[] = []) => {
    const found = recognise(toys, known, { isPresent: () => false, wasSeen: (one) => seen.includes(one) });
    return toys.map((one) => found.get(one)!.number);
  };

  it('prefers the name given in Intiface, then the index, then whoever is missing', () => {
    const left = knownToy(1, { label: 'Left' });
    const right = knownToy(2, { label: 'Right' });
    expect(numbersOf([toy(1, 'Right'), toy(2, 'Left')], [left, right])).toEqual([2, 1]);
    expect(numbersOf([toy(2), toy(1)], [knownToy(1), knownToy(2)])).toEqual([2, 1]);
    expect(numbersOf([toy(7)], [knownToy(1)])).toEqual([1]);
    expect(numbersOf([toy(1, 'Other')], [left])).toEqual([2]);
    const seen = knownToy(1);
    expect(numbersOf([toy(7)], [seen], [seen])).toEqual([2]);
    expect(numbersOf([toy(0), toy(1)], [])).toEqual([1, 2]);
  });
});
