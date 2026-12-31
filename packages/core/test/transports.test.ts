import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfigFlow, EntryContext, FlowContext, IntegrationManifest, SerialConnection } from '@nexumplus/sdk';
import { FakeBluetooth, FakeSerial } from '@nexumplus/sdk/testing';
import openRealMdns from 'multicast-dns';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createMdnsScanner, joinSockets, type MdnsResponse, type MdnsSocket } from '../src/discovery/mdns-scanner.ts';
import { startTestCore, type TestCoreOptions } from '../src/testing.ts';
import { BluetoothHub } from '../src/transports/bluetooth-hub.ts';
import { SerialHub } from '../src/transports/serial-hub.ts';
import { toDevice } from '../src/transports/system-bluetooth.ts';
import { toPortInfo, toTransportError, wakeOnReadiness } from '../src/transports/system-serial.ts';
import { deferred, FIXTURES, useFake } from './fake-integration.ts';

const SETTINGS = { baudRate: 19_200 };
const never = new AbortController().signal;

describe('Serial ports', () => {
  it('are lent to one owner at a time, and free again once closed or lost', async () => {
    const serial = new FakeSerial();
    serial.plug({ path: 'COM3' });
    serial.plug({ path: 'COM4' });
    const hub = new SerialHub(serial);
    const [first, second] = await Promise.allSettled([hub.open('COM3', SETTINGS, 'Box'), hub.open('COM3', SETTINGS, 'Other')]);
    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({ reason: { code: 'port_in_use', message: 'COM3 is used by "Box"' } });
    expect((await hub.list()).map(({ isFree }) => isFree)).toEqual([false, true]);

    await (first as PromiseFulfilledResult<SerialConnection>).value.close();
    expect((await hub.list()).map(({ isFree }) => isFree)).toEqual([true, true]);
    const connection = await hub.open('COM3', SETTINGS, 'Other');
    serial.unplug('COM3');
    expect(await connection.closed).toMatchObject({ code: 'closed' });
    await expect(hub.open('COM3', SETTINGS, 'Other')).rejects.toMatchObject({ code: 'port_not_found' });
    serial.plug({ path: 'COM3' });
    await hub.open('COM3', SETTINGS, 'Other');
  });

  it('wake the server when the library learns that bytes are there, as it does not do so itself', async () => {
    const poller = new EventEmitter();
    wakeOnReadiness({ port: { poller } });
    wakeOnReadiness({ port: {} });
    let ran = false;
    // What the library does: it settles a promise from a call that Node does not follow up.
    const waiting = new Promise<void>((resolve) => poller.once('readable', resolve)).then(() => (ran = true));
    const immediates = vi.spyOn(globalThis, 'setImmediate');
    onTestFinished(() => immediates.mockRestore());
    poller.emit('readable');
    expect(immediates).toHaveBeenCalledTimes(1);
    await waiting;
    expect(ran).toBe(true);
  });

  it('are described the same way by every system, and so are their errors', () => {
    const usb = { path: '/dev/ttyUSB0', vendorId: '403', productId: '6001', serialNumber: 'A1', manufacturer: 'FTDI' };
    expect(toPortInfo(usb)).toEqual({ ...usb, vendorId: '0403' });
    expect(toPortInfo({ path: 'COM1', manufacturer: '(Standard port types)', vendorId: undefined })).toEqual({ path: 'COM1' });
    const codeOf = (message: string, platform = 'linux') => toTransportError(new Error(message), platform).code;
    expect(codeOf('Error: No such file or directory, cannot open /dev/ttyUSB0')).toBe('port_not_found');
    expect(codeOf('Opening COM99: File not found')).toBe('port_not_found');
    expect(codeOf('Error Resource temporarily unavailable Cannot lock port')).toBe('port_in_use');
    expect(codeOf('Error: Permission denied, cannot open /dev/ttyUSB0')).toBe('access_denied');
    expect(codeOf('Opening COM3: Access denied', 'win32')).toBe('port_in_use');
    expect(codeOf('Something else')).toBe('failed');
  });
});

describe('The Bluetooth adapter', () => {
  const start = () => {
    const bluetooth = new FakeBluetooth();
    return { bluetooth, hub: new BluetoothHub(bluetooth, { idleMs: 10 }) };
  };

  it('scans once for everyone, only while someone looks, then is let go', async () => {
    const { bluetooth, hub } = start();
    bluetooth.add({ id: 'a1', name: 'One' });
    const seen: string[] = [];
    const stop = await hub.watch(({ id }) => seen.push(id), () => {});
    const scan = hub.scan(20, never);
    await vi.waitFor(() => expect(bluetooth.isScanning).toBe(true));
    bluetooth.add({ id: 'b2' });
    expect((await scan).map(({ id }) => id)).toEqual(['b2']);
    expect(seen).toEqual(['a1', 'b2']);
    expect(bluetooth.isScanning).toBe(true);
    await stop();
    expect(bluetooth).toMatchObject({ isScanning: false, isStarted: true });
    await vi.waitFor(() => expect(bluetooth.isStarted).toBe(false));
  });

  it('pauses its scan to connect, one device after the other', async () => {
    const { bluetooth, hub } = start();
    for (const id of ['a1', 'b2']) bluetooth.add({ id });
    let connecting = 0;
    let most = 0;
    const connect = bluetooth.connect.bind(bluetooth);
    bluetooth.connect = async (id) => {
      most = Math.max(most, (connecting += 1));
      await new Promise((resolve) => setTimeout(resolve, 5));
      connecting -= 1;
      // The fake refuses while it scans.
      return connect(id);
    };
    const stop = await hub.watch(() => {}, () => {});
    const links = await Promise.all([hub.connect('a1', {}, never), hub.connect('b2', {}, never)]);
    expect(most).toBe(1);
    expect(bluetooth.isScanning).toBe(true);
    await expect(hub.connect('a1', {}, never)).rejects.toMatchObject({ code: 'device_in_use' });
    await stop();
    // Links hold the adapter.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(bluetooth.isStarted).toBe(true);
    await Promise.all(links.map((link) => link.close()));
    await vi.waitFor(() => expect(bluetooth.isStarted).toBe(false));
  });

  it('waits for a device to come, without keeping others from connecting', async () => {
    const { bluetooth, hub } = start();
    const absent = hub.connect('late', {}, never);
    bluetooth.add({ id: 'a1' });
    await hub.connect('a1', {}, never);
    bluetooth.add({ id: 'late' });
    expect((await absent).id).toBe('late');

    await expect(hub.connect('nobody', { timeoutMs: 10 }, never)).rejects.toMatchObject({ code: 'unreachable' });
    const controller = new AbortController();
    const given = hub.connect('nobody', {}, controller.signal);
    controller.abort();
    await expect(given).rejects.toMatchObject({ code: 'closed' });
    expect(bluetooth.isScanning).toBe(false);
  });

  it('fails softly when it is missing or turned off, and is tried again later', async () => {
    const { bluetooth, hub } = start();
    bluetooth.isAvailable = false;
    await expect(hub.scan(10, never)).rejects.toMatchObject({ code: 'adapter_unavailable' });

    bluetooth.isAvailable = true;
    const peripheral = bluetooth.add({ id: 'a1' });
    const link = await hub.connect('a1', {}, never);
    const onFailure = vi.fn();
    await hub.watch(() => {}, onFailure);
    const waiting = hub.connect('nobody', {}, never);
    waiting.catch(() => {});
    await vi.waitFor(() => expect(bluetooth.isScanning).toBe(true));
    bluetooth.turnOff();
    expect(onFailure).toHaveBeenCalledOnce();
    await expect(waiting).rejects.toMatchObject({ code: 'adapter_unavailable' });
    expect(await link.closed).toMatchObject({ code: 'closed' });
    expect(peripheral.isConnected).toBe(false);

    bluetooth.isAvailable = true;
    expect((await hub.connect('a1', {}, never)).id).toBe('a1');
  });

  it('gives what devices say in the form of the SDK', () => {
    const advertisement = {
      localName: '47L121000\0',
      serviceUuids: ['180a'],
      manufacturerData: Buffer.from([0x4c, 0x00, 1, 2]),
    };
    const peripheral = { id: 'a1', rssi: -50, connectable: true, advertisement } as Parameters<typeof toDevice>[0];
    expect(toDevice(peripheral)).toEqual({
      id: 'a1',
      name: '47L121000',
      services: ['0000180a-0000-1000-8000-00805f9b34fb'],
      manufacturer: { id: 0x4c, data: Buffer.from([1, 2]) },
      rssi: -50,
      isConnectable: true,
    });
  });

  it('is played by a fake that carries reads, writes and notifications', async () => {
    const { bluetooth, hub } = start();
    const peripheral = bluetooth.add({
      id: 'a1',
      characteristics: [
        { service: '180f', uuid: '2a19', value: Uint8Array.of(80), canNotify: true },
        { service: '180c', uuid: '150a', write: 'without response' },
      ],
    });
    peripheral.onWrite = ({ data }) => peripheral.notify('180f', '2a19', data);
    const link = await hub.connect('a1', {}, never);
    expect([...(await link.read('180F', '2A19'))]).toEqual([80]);
    const received: number[][] = [];
    const stop = await link.subscribe('180f', '2a19', (data) => received.push([...data]));
    await link.write('180c', '150a', Uint8Array.of(1, 2));
    stop();
    await link.write('180c', '150a', Uint8Array.of(3));
    expect(received).toEqual([[1, 2]]);
    expect(peripheral.writes.map(({ withoutResponse }) => withoutResponse)).toEqual([true, true]);
    await expect(link.read('180c', '150a')).rejects.toMatchObject({ code: 'not_supported' });
    peripheral.lose();
    await expect(link.read('180f', '2a19')).rejects.toMatchObject({ code: 'closed' });
  });
});

describe('Integrations and transports', () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  /** The fake integration, under a manifest of its own. */
  function install(changes: Partial<IntegrationManifest>): string {
    const folder = mkdtempSync(join(tmpdir(), 'nexum-'));
    folders.push(folder);
    mkdirSync(join(folder, 'fake', 'dist'), { recursive: true });
    const manifest = { id: 'fake', name: 'Fake', version: '1.0.0', apiVersion: 1, official: false, ...changes };
    writeFileSync(join(folder, 'fake', 'manifest.json'), JSON.stringify(manifest));
    writeFileSync(join(folder, 'fake', 'dist', 'index.js'), 'export default globalThis.fake;');
    return folder;
  }

  async function start(options: TestCoreOptions) {
    const core = await startTestCore(options);
    onTestFinished(core.close);
    return core;
  }

  it('only meet when the manifest says so', async () => {
    let entry: EntryContext<unknown> | undefined;
    useFake({ setup: (context) => void (entry = context) });
    const core = await start({ integrationsPath: FIXTURES, hardware: { serial: new FakeSerial() } });
    await core.configure('fake');
    expect(() => entry!.serial).toThrow('does not declare the transport "serial"');
    expect(() => entry!.bluetooth).toThrow('does not declare the transport "bluetooth"');
  });

  it('let a flow try a port, then the entry have it, until its last word', async () => {
    const serial = new FakeSerial();
    const port = serial.plug({ path: 'COM3' }, (data, port) => port.send(data));
    const reply = (connection: SerialConnection) =>
      new Promise((resolve) => {
        connection.onData(resolve);
        void connection.write('?');
      });
    useFake({
      createFlow: ({ serial }: FlowContext): ConfigFlow => ({
        start: () => ({ type: 'form', step: 'port', title: 'Port', fields: [] }),
        submit: async () => {
          // Neither errors nor the port are handled: the server does.
          await reply(await serial.open('COM3', SETTINGS));
          return { type: 'create', title: 'Box', data: {} };
        },
      }),
      setup: async ({ serial }) => {
        const connection = await serial.open('COM3', SETTINGS);
        return () => connection.write('bye');
      },
    });
    const core = await start({ integrationsPath: install({ transports: ['serial'] }), hardware: { serial } });

    const other = await serial.open('COM3', SETTINGS);
    expect(await core.configure('fake', [{}])).toMatchObject({
      type: 'form',
      step: 'port',
      errors: [{ code: 'port_in_use' }],
    });
    await other.close();
    expect(await core.configure('fake', [{}])).toMatchObject({ type: 'created', entry: { status: 'ready' } });
    expect(port.isOpen).toBe(true);

    const [entry] = core.server.integrations.listEntries();
    expect(await core.server.integrations.reloadEntry(entry!.record.id)).toMatchObject({ status: 'ready' });
    serial.unplug('COM3');
    expect(await core.server.integrations.reloadEntry(entry!.record.id)).toMatchObject({
      status: 'failed',
      errorCode: 'port_not_found',
    });
    await core.server.integrations.setEnabled('fake', false);
    expect(port.isOpen).toBe(false);
    // The port was still there for the last word, except once unplugged.
    expect(port.written.map(String)).toEqual(['?', 'bye']);
  });

  it('free what a flow holds when it is cancelled, and explain a flow that cannot begin', async () => {
    const serial = new FakeSerial();
    const port = serial.plug({ path: 'COM3' });
    useFake({
      createFlow: ({ serial }) => ({
        start: async () => {
          await serial.open('COM3', SETTINGS);
          return { type: 'form', step: 'on', title: 'Turn it on', fields: [] };
        },
        submit: () => ({ type: 'abort', reason: 'no', message: 'No' }),
      }),
    });
    const core = await start({ integrationsPath: install({ transports: ['serial'] }), hardware: { serial } });
    const { id } = await core.configure('fake');
    expect(port.isOpen).toBe(true);
    expect(await core.configure('fake')).toMatchObject({ type: 'aborted', reason: 'port_in_use' });
    core.server.flows.cancel(id);
    await vi.waitFor(() => expect(port.isOpen).toBe(false));
  });

  it('close a link that opened too late', async () => {
    const bluetooth = new FakeBluetooth();
    const peripheral = bluetooth.add({ id: 'a1' });
    const connected = deferred<void>();
    const connect = bluetooth.connect.bind(bluetooth);
    bluetooth.connect = async (id) => {
      await connected.promise;
      return connect(id);
    };
    const outcome = vi.fn();
    useFake({ setup: ({ bluetooth }) => void bluetooth.connect('a1').then(outcome, outcome) });
    const core = await start({ integrationsPath: install({ transports: ['bluetooth'] }), hardware: { bluetooth } });
    await core.configure('fake');
    await vi.waitFor(() => expect(bluetooth.isStarted).toBe(true));
    await core.server.integrations.setEnabled('fake', false);
    connected.resolve();
    await vi.waitFor(() => expect(outcome).toHaveBeenCalledOnce());
    expect(outcome.mock.calls[0]![0]).toMatchObject({ code: 'closed' });
    expect(peripheral.isConnected).toBe(false);
  });

  it('refuse a manifest whose matchers could never work', async () => {
    const isInstalled = async (changes: Partial<IntegrationManifest>) => {
      const core = await start({ integrationsPath: install(changes) });
      return core.server.integrations.list().length === 1;
    };
    const match = (source: string, properties: Record<string, string | number>) => ({ discovery: [{ source, properties }] });
    expect(await isInstalled({ transports: ['serial'], ...match('serial', { vendorId: '0403' }) })).toBe(true);
    expect(await isInstalled(match('serial', { vendorId: '0403' }))).toBe(false);
    expect(await isInstalled({ transports: ['serial'], ...match('serial', { vendor: '0403' }) })).toBe(false);
    expect(await isInstalled({ transports: ['bluetooth'], ...match('bluetooth', { manufacturerId: '76' }) })).toBe(false);
    expect(await isInstalled({ transports: ['bluetooth'], ...match('bluetooth', { service: 'battery' }) })).toBe(false);
    expect(await isInstalled({ transports: ['network'], ...match('mdns', { name: 'box' }) })).toBe(false);
    expect(await isInstalled({ transports: ['network'], ...match('mdns', { type: '_two_words._tcp' }) })).toBe(true);
    expect(await isInstalled({ transports: ['network'], ...match('mdns', { type: '_two words._tcp' }) })).toBe(false);
    expect(await isInstalled({ transports: ['network'], ...match('mdns', { type: 'box._tcp' }) })).toBe(false);
  });

  it('recognise what the three scanners find', async () => {
    const serial = new FakeSerial();
    const bluetooth = new FakeBluetooth();
    const mdns = new FakeMdns();
    const integrationsPath = install({
      transports: ['serial', 'bluetooth', 'network'],
      discovery: [
        { source: 'serial', properties: { vendorId: '0403', manufacturer: 'e-stim*' } },
        { source: 'bluetooth', properties: { service: '180C' } },
        { source: 'bluetooth', properties: { name: '47L121*' } },
        { source: 'mdns', properties: { type: '_box._tcp', txt: 'model=2*' } },
      ],
    });
    useFake({});
    const core = await start({
      integrationsPath,
      hardware: { serial, bluetooth, mdns: async () => mdns },
    });
    serial.plug({ path: 'COM1' });
    serial.plug({ path: 'COM3', vendorId: '0403', productId: '6001', serialNumber: 'A1', manufacturer: 'E-Stim Systems' });
    serial.plug({ path: 'COM4', vendorId: '1a86', productId: '7523' });
    bluetooth.add({ id: 'a1', name: '47L121000' });
    bluetooth.add({ id: 'b2', services: ['180c'] });
    bluetooth.add({ id: 'c3', name: 'Watch' });
    bluetooth.add({ id: 'd4' });

    const { discovery, state } = core.server;
    const { unsubscribe } = state.subscribe('discovery', () => {});
    await vi.waitFor(() => expect(mdns.asked).toContain('PTR _box._tcp.local'));
    mdns.answer([{ name: '_box._tcp.local', type: 'PTR', data: 'Bedroom._box._tcp.local' }]);
    expect(mdns.asked).toContain('SRV bedroom._box._tcp.local');
    mdns.answer([
      { name: 'Bedroom._box._tcp.local', type: 'SRV', data: { target: 'box.local', port: 8080 } },
      { name: 'Bedroom._box._tcp.local', type: 'TXT', data: [Buffer.from('model=2B')] },
      { name: 'box.local', type: 'A', data: '192.168.1.9' },
      { name: 'other.local', type: 'A', data: '192.168.1.8' },
    ]);
    await vi.waitFor(() => expect(discovery.list()).toHaveLength(4));
    const found = Object.fromEntries(discovery.list().map(({ source, name, claims }) => [`${source} ${name}`, claims.length]));
    expect(found).toEqual({
      'serial E-Stim Systems (COM3)': 1,
      'bluetooth 47L121000': 1,
      // It says no name, and is only known by the integration.
      'bluetooth Fake': 1,
      'mdns Bedroom': 1,
    });
    expect(state.read('discovery')).toMatchObject({
      'scanner.serial': 'scanning',
      'scanner.bluetooth': 'scanning',
      'scanner.mdns': 'scanning',
    });
    const service = discovery.list().find(({ source }) => source === 'mdns')!;
    expect(discovery.get(service.id).properties).toEqual({
      type: '_box._tcp',
      name: 'Bedroom',
      host: 'box.local',
      port: 8080,
      txt: ['model=2B'],
      addresses: ['192.168.1.9'],
    });

    mdns.answer([{ name: '_box._tcp.local', type: 'PTR', ttl: 0, data: 'Bedroom._box._tcp.local' }]);
    expect(discovery.list().some(({ source }) => source === 'mdns')).toBe(false);
    bluetooth.turnOff();
    expect(state.read('discovery')).toMatchObject({ 'scanner.bluetooth': 'failed', 'scanner.serial': 'scanning' });
    unsubscribe();
    await vi.waitFor(() => expect(mdns.isOpen).toBe(false));
  });

  it('find a service whose type has an underscore, with real messages', async () => {
    // A port of its own, so that nothing else on this machine nor its networks is involved.
    const options = { port: 45_353 + Math.floor(Math.random() * 1_000), interface: '127.0.0.1', bind: '0.0.0.0' };
    const responder = openRealMdns(options);
    const socket = openRealMdns(options);
    onTestFinished(() => void responder.destroy());
    const asked: string[] = [];
    responder.on('query', ({ questions }) => {
      asked.push(...questions.map(({ name }) => name));
      if (!questions.some(({ name }) => name === '_two_words._tcp.local')) return;
      responder.respond([
        { name: '_two_words._tcp.local', type: 'PTR', ttl: 120, data: 'Desk._two_words._tcp.local' },
        { name: 'Desk._two_words._tcp.local', type: 'SRV', data: { target: 'desk.local', port: 12_345 } },
        { name: 'desk.local', type: 'A', data: '127.0.0.1' },
      ]);
    });
    await Promise.all([responder, socket].map((one) => new Promise((resolve) => one.once('ready', resolve as () => void))));
    const found = vi.fn();
    const scanner = createMdnsScanner(async () => socket, () => ['_two_words._tcp']);
    const stop = await scanner.start({ found, lost: () => {}, failed: () => {} });
    onTestFinished(() => void stop());
    await vi.waitFor(() => expect(found).toHaveBeenCalled(), 3_000);
    expect(asked).toContain('_two_words._tcp.local');
    expect(found.mock.lastCall![0]).toMatchObject({
      name: 'Desk',
      properties: { type: '_two_words._tcp', host: 'desk.local', port: 12_345, addresses: ['127.0.0.1'] },
    });
  });

  it('ask on every network of the machine, and do without one that fails', () => {
    const [vpn, home] = [new FakeMdns(), new FakeMdns()];
    const joined = joinSockets([vpn, home]);
    const onResponse = vi.fn();
    const onError = vi.fn();
    joined.on('response', onResponse);
    joined.on('error', onError);
    joined.query([{ name: '_box._tcp.local', type: 'PTR' }]);
    home.answer([]);
    expect(onResponse).toHaveBeenCalledOnce();

    vpn.fail(new Error('down'));
    expect(vpn.isOpen).toBe(false);
    joined.query([{ name: '_box._tcp.local', type: 'PTR' }]);
    expect([vpn.asked.length, home.asked.length]).toEqual([1, 2]);
    expect(onError).not.toHaveBeenCalled();
    home.fail(new Error('down'));
    expect(onError).toHaveBeenCalledOnce();
  });

  it('only start the scanners an integration can use when its flow looks around', async () => {
    const serial = new FakeSerial();
    const list = vi.spyOn(serial, 'list');
    const bluetooth = new FakeBluetooth();
    const mdns = vi.fn(async () => new FakeMdns());
    bluetooth.add({ id: 'a1', name: 'Box' });
    const integrationsPath = install({
      transports: ['bluetooth'],
      discovery: [{ source: 'bluetooth', properties: { name: 'box' } }],
    });
    useFake({});
    const core = await start({ integrationsPath, hardware: { serial, bluetooth, mdns } });
    expect(bluetooth.isStarted).toBe(false);
    expect((await core.discover('fake')).map(({ key }) => key)).toEqual(['a1']);
    expect(list).not.toHaveBeenCalled();
    // Nobody asks for any service type, whoever looks.
    core.server.state.subscribe('discovery', () => {}).unsubscribe();
    expect(mdns).not.toHaveBeenCalled();
  });
});

class FakeMdns implements MdnsSocket {
  readonly asked: string[] = [];
  isOpen = true;
  #onResponse: ((packet: MdnsResponse) => void) | undefined;
  #onError: ((error: Error) => void) | undefined;

  on(event: 'response' | 'error', listener: ((packet: MdnsResponse) => void) | ((error: Error) => void)): void {
    if (event === 'response') this.#onResponse = listener as (packet: MdnsResponse) => void;
    else this.#onError = listener as (error: Error) => void;
  }

  query(questions: { name: string; type: string }[]): void {
    this.asked.push(...questions.map(({ name, type }) => `${type} ${name}`));
  }

  answer(answers: MdnsResponse['answers']): void {
    this.#onResponse?.({ answers, additionals: [] });
  }

  fail(error: Error): void {
    this.#onError?.(error);
  }

  destroy(): void {
    this.isOpen = false;
  }
}
