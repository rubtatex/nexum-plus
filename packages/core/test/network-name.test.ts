import type { Socket } from 'node:dgram';
import { EventEmitter } from 'node:events';
import { decode, encode, type Packet } from 'dns-packet';
import openMdns from 'multicast-dns';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { NetworkName, type NamePacket, type NameRecord, type NameSocket, type NetworkAddress, type NetworkNameSystem } from '../src/system/network-name.ts';
import { Settings } from '../src/system/settings.ts';
import { openSqliteStorage } from '../src/storage/sqlite.ts';
import { browser, onboard, signInAs, startTestServer } from './helpers.ts';

type Peer = { address: string; port: number };
type Sent = NamePacket & { from: string; to: Peer | undefined; kind: 'query' | 'response' };

/** No real one is ever opened by a test: it would speak to the network of whoever runs it. */
class FakeSocket implements NameSocket {
  readonly address: string;
  readonly #sent: Sent[];
  readonly #listeners = new Map<string, ((...args: never[]) => void)[]>();
  isOpen = true;

  constructor(address: string, sent: Sent[]) {
    this.address = address;
    this.#sent = sent;
  }

  on(event: string, listener: (...args: never[]) => void): void {
    this.#listeners.set(event, [...(this.#listeners.get(event) ?? []), listener]);
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.#listeners.get(event) ?? []) (listener as (...all: unknown[]) => void)(...args);
  }

  query(packet: NamePacket): void {
    if (this.isOpen) this.#sent.push({ ...packet, from: this.address, to: undefined, kind: 'query' });
  }

  respond(packet: NamePacket, to?: Peer, done?: () => void): void {
    // As the real one: it leaves a little later, unless the socket is closed first.
    setImmediate(() => {
      if (!this.isOpen) return;
      this.#sent.push({ ...packet, from: this.address, to, kind: 'response' });
      done?.();
    });
  }

  destroy(): void {
    this.isOpen = false;
  }
}

const HOME: NetworkAddress = { address: '192.168.1.20', netmask: '255.255.255.0' };
const OTHER: NetworkAddress = { address: '10.0.0.5', netmask: '255.255.255.0' };
const PEER = { address: '192.168.1.50', port: 5353 };

/** The network and the other machines on it: `others` are the names they have. */
function makeNetwork(networks = [HOME], machineName = 'raspberrypi') {
  const sent: Sent[] = [];
  const sockets: FakeSocket[] = [];
  const others = new Map<string, string>();
  const state = { networks, own: ['127.0.0.1', '192.168.1.21'], failure: undefined as Error | undefined };
  const system: NetworkNameSystem = {
    hostname: machineName,
    listNetworks: () => state.networks,
    listOwnAddresses: () => [...state.own, ...state.networks.map(({ address }) => address)],
    open: async (address) => {
      const socket = new FakeSocket(address, sent);
      sockets.push(socket);
      const query = socket.query.bind(socket);
      socket.query = (packet) => {
        query(packet);
        for (const { name } of packet.questions ?? []) {
          const holder = others.get(name);
          if (holder) queueMicrotask(() => socket.emit('response', { answers: [record(name, holder)] }));
        }
      };
      setImmediate(() => (state.failure ? socket.emit('error', state.failure) : socket.emit('ready')));
      return socket;
    },
  };
  return { system, sent, sockets, others, state, open: () => sockets.filter(({ isOpen }) => isOpen) };
}

const record = (name: string, data: string, ttl = 120): NameRecord => ({ name, type: 'A', ttl, data });
const ask = (type: string, name = 'nexum.local'): NamePacket => ({ questions: [{ name, type }], answers: [] });

function make(network = makeNetwork(), storage = openSqliteStorage(':memory:')) {
  const warnings: string[] = [];
  const log = pino({ level: 'warn' }, { write: (line: string) => void warnings.push((JSON.parse(line) as { msg: string }).msg) });
  const settings = new Settings(storage.settings);
  const name = new NetworkName({ settings, log, system: network.system });
  onTestFinished(() => name.close());
  return { ...network, name, settings, storage, warnings };
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const close = (name: NetworkName) => Promise.all([name.close(), wait(10)]);
const answersOf = (sent: Sent[]) => sent.filter(({ kind }) => kind === 'response');

async function hold(made = make()) {
  made.name.start('0.0.0.0');
  await wait(2_000);
  expect(made.name.status.state).toBe('held');
  made.sent.length = 0;
  return made;
}

describe('the name on the network', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'performance'] }));
  afterEach(() => void vi.useRealTimers());

  it('asks three times, then announces twice', async () => {
    const { name, sent } = make();
    expect(name.status).toEqual({ state: 'probing', host: null });
    name.start('0.0.0.0');
    await wait(600);
    expect(sent).toHaveLength(3);
    expect(sent[0]).toMatchObject({ kind: 'query', questions: [{ name: 'nexum.local', type: 'A' }], authorities: [{ type: 'A', data: HOME.address }] });
    expect(name.host).toBeUndefined();
    await wait(200);
    expect(name.status).toEqual({ state: 'held', host: 'nexum.local' });
    expect(answersOf(sent)).toHaveLength(1);
    await wait(1_100);
    expect(answersOf(sent)).toHaveLength(2);
    expect(answersOf(sent)[1]).toMatchObject({ to: undefined, answers: [{ name: 'nexum.local', type: 'A', ttl: 120, flush: true, data: HOME.address }, { type: 'NSEC' }] });
    await wait(60_000);
    expect(sent).toHaveLength(5);
  });

  it('answers with the address, and says there is no IPv6 one', async () => {
    const { sent, sockets } = await hold();
    const [socket] = sockets;
    const exchange = async (packet: NamePacket, from = PEER) => {
      sent.length = 0;
      socket!.emit('query', packet, from);
      await wait(300);
      return sent[0];
    };
    const address = { type: 'A', data: HOME.address };
    const nothingElse = { type: 'NSEC', flush: true, data: { nextDomain: 'nexum.local', rrtypes: ['A'] } };
    expect(await exchange(ask('A', 'NEXUM.local'))).toMatchObject({ answers: [address, nothingElse] });
    expect(await exchange(ask('ANY'))).toMatchObject({ answers: [address, nothingElse] });
    // Windows gives the name up when the address is not among the answers.
    expect(await exchange(ask('AAAA'))).toMatchObject({ answers: [address, nothingElse] });
    expect(await exchange(ask('TXT'))).toBeUndefined();
    expect(await exchange(ask('A', 'raspberrypi.local'))).toBeUndefined();
    expect(await exchange(ask('A', 'nexum-2.local'))).toBeUndefined();
    // Who asks knows it already.
    expect(await exchange({ ...ask('A'), answers: [record('nexum.local', HOME.address)] })).toBeUndefined();
    // The same question, heard twice.
    socket!.emit('query', ask('A'), PEER);
    socket!.emit('query', ask('A'), PEER);
    await wait(300);
    expect(sent).toHaveLength(1);
  });

  it('answers a plain DNS client directly, only when it is on the same network', async () => {
    const { sent, sockets } = await hold();
    const dig = { address: PEER.address, port: 40_000 };
    sockets[0]!.emit('query', { id: 7, ...ask('A') }, dig);
    sockets[0]!.emit('query', { id: 8, ...ask('A') }, { address: '203.0.113.9', port: 40_000 });
    await wait(10);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ id: 7, to: dig, questions: [{ name: 'nexum.local' }], answers: [{ data: HOME.address, ttl: 10, flush: false }] });
  });

  it('speaks through the real library as the protocol wants', async () => {
    // Under the library, in place of the socket of the system.
    const sent: { packet: Packet; bytes: Buffer; to: string }[] = [];
    const calls: string[] = [];
    let isClosed = false;
    const note = (name: string) => (...args: unknown[]) => void calls.push([name, ...args.filter((value) => typeof value !== 'function')].join(' '));
    const under = Object.assign(new EventEmitter(), {
      bind: (port: number, address: string, done: () => void) => {
        note('bind')(port, address);
        setImmediate(() => (under.emit('listening'), done()));
      },
      addMembership: note('join'),
      dropMembership: note('leave'),
      setMulticastInterface: note('through'),
      setMulticastTTL: note('ttl'),
      setMulticastLoopback: note('loopback'),
      send: (bytes: Buffer, _start: number, _length: number, port: number, address: string, done: () => void) =>
        setImmediate(() => {
          if (isClosed) return;
          sent.push({ packet: decode(bytes), bytes, to: `${address}:${port}` });
          done();
        }),
      close: () => void (isClosed = true),
    });
    const network = makeNetwork();
    network.system.open = async (address) => openMdns({ interface: address, bind: '0.0.0.0', socket: under as unknown as Socket }) as unknown as NameSocket;
    const { name } = make(network);
    name.start('0.0.0.0');
    await wait(3_000);
    expect(calls).toEqual(['bind 5353 0.0.0.0', `join 224.0.0.251 ${HOME.address}`, `through ${HOME.address}`, 'ttl 255', 'loopback true']);
    expect(sent.map(({ packet }) => packet.type)).toEqual(['query', 'query', 'query', 'response', 'response']);
    expect(sent[0]!.packet).toMatchObject({ authorities: [{ name: 'nexum.local', type: 'A', data: HOME.address }] });
    expect(new Set(sent.map(({ to }) => to))).toEqual(new Set(['224.0.0.251:5353']));

    sent.length = 0;
    under.emit('message', encode({ type: 'query', questions: [{ name: 'nexum.local', type: 'AAAA' }] }), PEER);
    under.emit('message', encode({ type: 'query', id: 7, questions: [{ name: 'nexum.local', type: 'A' }] }), { address: PEER.address, port: 40_000 });
    under.emit('message', Buffer.from('nonsense'), PEER);
    await wait(10);
    expect(sent[0]!.packet).toMatchObject({
      answers: [
        { type: 'A', flush: true, data: HOME.address },
        { type: 'NSEC', flush: true, ttl: 120, data: { nextDomain: 'nexum.local', rrtypes: ['A'] } },
      ],
    });
    // Block 0, one byte, only the bit of A.
    expect(sent[0]!.bytes.includes(Buffer.from([0, 1, 0x40]))).toBe(true);
    expect(sent[1]).toMatchObject({ to: `${PEER.address}:40000`, packet: { id: 7, answers: [{ type: 'A', flush: false, ttl: 10 }] } });

    sent.length = 0;
    await close(name);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.packet).toMatchObject({ answers: [{ name: 'nexum.local', type: 'A', ttl: 0 }] });
    expect(isClosed).toBe(true);
  });

  it('gives on each network the address it has there', async () => {
    const { sent, sockets } = await hold(make(makeNetwork([HOME, OTHER])));
    // On Linux both sockets hear it.
    for (const socket of sockets) socket.emit('query', ask('A'), PEER);
    await wait(10);
    expect(sent.map(({ from, answers }) => [from, answers![0]!.data])).toEqual([[HOME.address, HOME.address]]);
  });

  it('leaves a name to the machine that has it, and remembers its own', async () => {
    const network = makeNetwork();
    network.others.set('nexum.local', PEER.address).set('nexum-2.local', '192.168.1.51');
    const first = make(network);
    first.name.start('0.0.0.0');
    await wait(1_000);
    expect(first.name.status).toEqual({ state: 'held', host: 'nexum-3.local' });
    await close(first.name);

    network.others.clear();
    const again = make(network, first.storage);
    again.name.start('0.0.0.0');
    await wait(1_000);
    expect(again.name.host).toBe('nexum-3.local');
    await close(again.name);

    network.others.set('nexum-3.local', PEER.address);
    const last = make(network, first.storage);
    last.name.start('0.0.0.0');
    await wait(1_000);
    expect(last.name.host).toBe('nexum.local');
  });

  it('announces nothing when none is free, until it is asked again', async () => {
    const network = makeNetwork();
    for (const suffix of ['', '-2', '-3', '-4', '-5', '-6', '-7', '-8', '-9']) network.others.set(`nexum${suffix}.local`, PEER.address);
    const { name, sent, others, warnings } = make(network);
    name.start('0.0.0.0');
    await wait(30_000);
    expect(name.status).toEqual({ state: 'taken', host: null });
    expect(answersOf(sent)).toEqual([]);
    expect(warnings).toHaveLength(1);
    others.clear();
    const updated = name.update({ name: 'nexum' });
    await wait(1_000);
    await updated;
    expect(name.host).toBe('nexum.local');
  });

  it('shares its name with avahi, when it is that of the machine', async () => {
    const network = makeNetwork([HOME], 'nexum');
    network.others.set('nexum.local', '192.168.1.21');
    const { name, sent, sockets } = await hold(make(network));
    sockets[0]!.emit('query', ask('AAAA'), PEER);
    sockets[0]!.emit('query', ask('A'), PEER);
    await wait(10);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.additionals).toBeUndefined();
    sent.length = 0;
    await close(name);
    expect(sent).toEqual([]);
  });

  it('moves to another name when another machine really has its own', async () => {
    const { name, sockets, others, warnings, settings } = await hold();
    const claim = () => sockets[0]!.emit('response', { answers: [record('nexum.local', PEER.address)] });
    claim();
    await wait(3_000);
    // Nobody answered: a mistake, or the other one left.
    expect(name.host).toBe('nexum.local');
    others.set('nexum.local', PEER.address);
    await wait(10_000);
    claim();
    expect(name.host).toBe('nexum.local');
    await wait(3_000);
    expect(name.host).toBe('nexum-2.local');
    expect(settings.readNetworkName().held).toBe('nexum-2');
    expect(warnings).toHaveLength(1);
  });

  it('follows the networks that come, change and go', async () => {
    const { name, state, sent, open } = make(makeNetwork([]));
    name.start('0.0.0.0');
    expect(name.status.state).toBe('no_network');
    state.networks = [HOME];
    await wait(12_000);
    expect(name.status.state).toBe('held');
    sent.length = 0;
    state.networks = [{ ...HOME, address: '192.168.1.77' }];
    await wait(12_000);
    expect(open().map(({ address }) => address)).toEqual(['192.168.1.77']);
    expect(answersOf(sent).map(({ answers }) => answers![0]!.data)).toEqual(['192.168.1.77', '192.168.1.77']);
    state.networks = [];
    await wait(10_000);
    expect(name.status).toEqual({ state: 'no_network', host: null });
    // Pages opened with it work as soon as the network is back.
    expect(name.host).toBe('nexum.local');
    expect(open()).toEqual([]);
  });

  it('opens again a socket that failed', async () => {
    const network = makeNetwork();
    network.state.failure = new Error('EADDRINUSE');
    const { name, state, sockets, warnings, open } = make(network);
    name.start('0.0.0.0');
    await wait(25_000);
    expect(name.status.state).toBe('no_network');
    expect(warnings).toHaveLength(1);
    state.failure = undefined;
    await wait(11_000);
    expect(name.status.state).toBe('held');
    sockets.at(-1)!.emit('error', new Error('gone'));
    expect(open()).toEqual([]);
    await wait(11_000);
    expect(name.status.state).toBe('held');
  });

  it('only announces the address the server listens on', async () => {
    const { name, open } = make(makeNetwork([HOME, OTHER]));
    name.start(OTHER.address);
    await wait(1_000);
    expect(open().map(({ address }) => address)).toEqual([OTHER.address]);
  });

  it.each(['127.0.0.1', '127.0.1.1', '::1', '::ffff:127.0.0.1'])('opens nothing when the server listens on %s', async (address) => {
    const { name, sockets } = make();
    name.start(address);
    await name.update({ name: 'salon' });
    await wait(20_000);
    expect(name.status).toEqual({ state: 'local_only', host: null });
    expect(sockets).toEqual([]);
  });

  it('releases a name when it changes, is turned off, or the server stops', async () => {
    const { name, sent, open } = await hold();
    const goodbyes = () => answersOf(sent.splice(0)).flatMap(({ answers }) => answers!.filter(({ ttl }) => ttl === 0).map((gone) => gone.name));
    const renamed = name.update({ name: 'salon' });
    expect(name.host).toBeUndefined();
    await wait(1_000);
    await renamed;
    expect(name.host).toBe('salon.local');
    expect(goodbyes()).toEqual(['nexum.local']);
    await name.update({ enabled: false });
    await wait(10);
    expect(name.status).toEqual({ state: 'off', host: null });
    expect(goodbyes()).toEqual(['salon.local']);
    expect(open()).toEqual([]);
    const enabled = name.update({ enabled: true });
    await wait(1_000);
    await enabled;
    expect(name.host).toBe('salon.local');
    sent.length = 0;
    await close(name);
    expect(goodbyes()).toEqual(['salon.local']);
    expect(open()).toEqual([]);
  });

  it('does not wait for a goodbye that does not leave', async () => {
    const { name, sockets } = await hold();
    sockets[0]!.respond = () => {};
    const closed = name.close();
    await wait(500);
    await closed;
  });
});

describe('the name on the network, over the API', () => {
  it('is that of the system when the server listens to its own machine, and nothing is opened', async () => {
    const { system, sockets } = makeNetwork();
    const server = await startTestServer({ networkName: system });
    const { cookie } = await onboard(server);
    await server.app.listen({ host: '127.0.0.1', port: 0 });
    const send = browser(server, cookie);
    const expected = { enabled: true, name: 'nexum', state: 'local_only', host: null, url: null };
    expect(await send('GET', '/settings/network-name')).toMatchObject({ status: 200, body: expected });
    expect(await send('PATCH', '/settings/network-name', { name: 'salon' })).toMatchObject({ status: 200, body: { ...expected, name: 'salon' } });
    expect((await send('PATCH', '/settings/network-name', { enabled: false })).body).toMatchObject({ enabled: false, state: 'off' });
    for (const name of ['', '-a', 'a-', 'Salon', 'a.b', 'a_b', 'é', 'a'.repeat(33)]) {
      expect((await send('PATCH', '/settings/network-name', { name })).status, name).toBe(400);
    }
    expect((await send('PATCH', '/settings/network-name', {})).status).toBe(400);
    expect(sockets).toEqual([]);
    const viewer = await signInAs(server, 'viewer');
    expect((await browser(server, viewer.cookie)('GET', '/settings/network-name')).status).toBe(403);
    expect((await browser(server, viewer.cookie)('PATCH', '/settings/network-name', { enabled: true })).status).toBe(403);
  });

  it('accepts in requests the name it holds, and no other', async () => {
    const network = makeNetwork();
    const server = await startTestServer({ networkName: network.system });
    const { cookie } = await onboard(server);
    const statusOf = async (host: string) => (await server.app.inject({ url: '/api/v1/onboarding', headers: { host } })).statusCode;
    expect(await statusOf('nexum.local')).toBe(403);
    // Without listening for real: it would be on the network.
    server.networkName.start('0.0.0.0');
    await vi.waitFor(() => expect(server.networkName.status.state).toBe('held'), 3_000);
    expect(await statusOf('nexum.local')).toBe(200);
    expect(await statusOf('NEXUM.local:8642')).toBe(200);
    expect(await statusOf('nexum-2.local')).toBe(403);
    expect(await statusOf('nexum')).toBe(403);
    expect((await browser(server)('GET', '/onboarding')).body.networkName).toEqual({ state: 'held', host: 'nexum.local' });
    const { body } = await browser(server, cookie)('PATCH', '/settings/network-name', { name: 'salon' });
    expect(body).toEqual({ enabled: true, name: 'salon', state: 'held', host: 'salon.local', url: 'http://salon.local' });
    expect(await statusOf('nexum.local')).toBe(403);
    expect(await statusOf('salon.local')).toBe(200);
  });
});
