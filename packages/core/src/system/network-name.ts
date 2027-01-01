import { hostname, networkInterfaces } from 'node:os';
import type { FastifyBaseLogger } from 'fastify';
import type { Settings } from './settings.ts';

const LOOK_INTERVAL_MS = 10_000;
/** RFC 6762 §8.1. */
const PROBES = 3;
const PROBE_INTERVAL_MS = 250;
const ANNOUNCE_AGAIN_MS = 1_000;
/** `nexum`, then `nexum-2` to `nexum-9`. */
const LAST_NUMBER = 9;
const TTL_S = 120;
/** RFC 6762 §6.7, for who does not listen to the group. */
const DIRECT_TTL_S = 10;
const MDNS_PORT = 5353;
/** On Linux, each socket hears what arrives on any interface: one question may come several times. */
const SAME_QUESTION_MS = 200;
/** Two servers that find each other must not ask at the same time: the first to ask gives way. */
const CONTEST_DELAY_MS = 2_000;
const CONTEST_PAUSE_MS = 10_000;
const GOODBYE_TIMEOUT_MS = 500;

export interface NetworkAddress {
  address: string;
  netmask: string;
}

export interface NameRecord {
  name: string;
  type: string;
  ttl?: number;
  flush?: boolean;
  data?: unknown;
}

export interface NamePacket {
  id?: number;
  questions?: { name: string; type: string }[];
  answers?: NameRecord[];
  authorities?: NameRecord[];
  additionals?: NameRecord[];
}

interface Peer {
  address: string;
  port: number;
}

/** The part of `multicast-dns` that is used. Nothing it does fails otherwise than through `error` and `done`. */
export interface NameSocket {
  on(event: 'ready', listener: () => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'query' | 'response', listener: (packet: NamePacket, from: Peer) => void): unknown;
  query(packet: NamePacket): void;
  /** To the whole network when `to` is undefined. */
  respond(packet: NamePacket, to?: Peer, done?: () => void): void;
  destroy(): void;
}

export interface NetworkNameSystem {
  /** A socket for the interface that has this address. */
  open(address: string): Promise<NameSocket>;
  /** One address for each interface that leads to a network. */
  listNetworks(): NetworkAddress[];
  /** All the addresses of this machine. */
  listOwnAddresses(): string[];
  /** The name of this machine, which `avahi-daemon` may announce. */
  hostname: string;
}

export const NETWORK_NAME_STATES = ['held', 'probing', 'taken', 'off', 'no_network', 'local_only'] as const;
export type NetworkNameState = (typeof NETWORK_NAME_STATES)[number];

export interface NetworkNameStatus {
  state: NetworkNameState;
  /** Such as `nexum.local`. Null unless `state` is `held`. */
  host: string | null;
}

interface Link extends NetworkAddress {
  /** Undefined while it opens. */
  socket: NameSocket | undefined;
  answeredAt: number;
}

export function createNetworkNameSystem(): NetworkNameSystem {
  const list = () => Object.values(networkInterfaces()).map((all = []) => all.filter(({ family }) => family === 'IPv4'));
  return {
    open: async (address) => {
      const { default: open } = await import('multicast-dns');
      // Bound to an address, a socket hears nothing sent to the group on Linux.
      return open({ interface: address, bind: '0.0.0.0' }) as unknown as NameSocket;
    },
    listNetworks: () =>
      list().flatMap((all) => {
        const found = all.find(({ internal }) => !internal);
        return found ? [{ address: found.address, netmask: found.netmask }] : [];
      }),
    listOwnAddresses: () => list().flatMap((all) => all.map(({ address }) => address)),
    hostname: hostname(),
  };
}

/**
 * Makes `http://nexum.local` lead here, by answering for that name over mDNS. A name that leads to another machine is
 * left to it, for `nexum-2`, `nexum-3`… Nothing here may fail the server: without network, it waits for one.
 */
export class NetworkName {
  readonly #settings: Settings;
  readonly #log: FastifyBaseLogger;
  readonly #system: NetworkNameSystem | undefined;
  readonly #machineName: string | undefined;
  readonly #links = new Map<string, Link>();
  /** The address the server listens on, once it does. */
  #listened: string | undefined;
  #timer: NodeJS.Timeout | undefined;
  #isClosed = false;
  /** Kept while the network is away: pages opened before still use it when it returns. */
  #held: string | undefined;
  #isTaken = false;
  /** The name being asked for, and what to do when another machine has it. Nothing is answered meanwhile. */
  #asked: { name: string; refuse: () => void } | undefined;
  /** What was started before the last change gives up. */
  #round = 0;
  #contestedAt = -Infinity;
  #warnedOf: string | undefined;
  #hasFailed = false;
  #waiting: (() => void)[] = [];

  /** Without `system`, the name is never announced. */
  constructor({ settings, log, system }: { settings: Settings; log: FastifyBaseLogger; system: NetworkNameSystem | undefined }) {
    this.#settings = settings;
    this.#log = log;
    this.#system = system;
    this.#machineName = system?.hostname.toLowerCase().split('.')[0];
  }

  /** The only name to accept in requests, even while it is checked again. */
  get host(): string | undefined {
    return this.#held && `${this.#held}.local`;
  }

  get status(): NetworkNameStatus {
    const state = this.#readState();
    return { state, host: state === 'held' ? this.host! : null };
  }

  /** `address` is what the server listens on: nobody else reaches a loopback one, so nothing is then announced. */
  start(address: string): void {
    this.#listened = address;
    this.#apply();
  }

  /** Resolves once it is known what came of it. */
  async update(changes: { enabled?: boolean | undefined; name?: string | undefined }): Promise<void> {
    const before = this.#settings.readNetworkName();
    const after = this.#settings.updateNetworkName(changes);
    if (after.enabled !== before.enabled || after.name !== before.name) {
      const released = this.#release();
      if (!after.enabled) this.#closeLinks(released);
      this.#apply();
    } else if (this.#isTaken) {
      // Asked for again: it may be free by now.
      this.#settle();
    }
    while (!this.#isClosed && this.#readState() === 'probing' && this.#listened !== undefined) {
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    }
  }

  /** Says goodbye. Never rejects, and never takes long. */
  async close(): Promise<void> {
    this.#isClosed = true;
    clearInterval(this.#timer);
    const released = this.#release();
    this.#closeLinks(released);
    this.#notify();
    await released;
  }

  #readState(): NetworkNameState {
    if (!this.#settings.readNetworkName().enabled) return 'off';
    if (!this.#system || (this.#listened !== undefined && isLoopback(this.#listened))) return 'local_only';
    if (this.#listened === undefined) return 'probing';
    if (this.#links.size === 0) return 'no_network';
    if (this.#listReady().length === 0) return 'probing';
    if (this.#held !== undefined) return 'held';
    return this.#isTaken ? 'taken' : 'probing';
  }

  /** Follows the settings. */
  #apply(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    const mayRun = this.#system && this.#listened !== undefined && !isLoopback(this.#listened) && !this.#isClosed;
    if (!mayRun || !this.#settings.readNetworkName().enabled) return;
    this.#timer = setInterval(() => this.#look(), LOOK_INTERVAL_MS).unref();
    this.#look();
    if (this.#listReady().length > 0) this.#settle();
  }

  /** Interfaces come and go, and their addresses change. A socket that failed is opened again here. */
  #look(): void {
    const isEverywhere = this.#listened === '0.0.0.0' || this.#listened === '::';
    let networks: NetworkAddress[] = [];
    try {
      networks = this.#system!.listNetworks().filter(({ address }) => isEverywhere || address === this.#listened);
    } catch (error) {
      this.#log.debug({ err: error }, 'could not list the networks');
    }
    const present = new Set(networks.map(toKey));
    for (const [key, link] of this.#links) if (!present.has(key)) this.#drop(link);
    for (const network of networks) if (!this.#links.has(toKey(network))) void this.#open(network);
  }

  async #open(network: NetworkAddress): Promise<void> {
    const link: Link = { ...network, socket: undefined, answeredAt: -Infinity };
    this.#links.set(toKey(network), link);
    const isCurrent = () => this.#links.get(toKey(network)) === link;
    const fail = (error: unknown) => {
      if (!isCurrent()) return;
      // Tried again at each look: once is enough.
      this.#log[this.#hasFailed ? 'debug' : 'warn']({ err: error, address: network.address }, 'the network name cannot be announced on this network');
      this.#hasFailed = true;
      this.#drop(link);
    };
    try {
      const socket = await this.#system!.open(network.address);
      if (!isCurrent()) return destroy(socket);
      socket.on('error', (error) => {
        destroy(socket);
        fail(error);
      });
      socket.on('query', (packet, from) => isCurrent() && this.#answer(link, packet, from));
      socket.on('response', (packet) => isCurrent() && this.#hear(packet));
      socket.on('ready', () => {
        if (!isCurrent()) return destroy(socket);
        link.socket = socket;
        // Someone on that network may have the name already.
        this.#settle();
      });
    } catch (error) {
      fail(error);
    }
  }

  #drop(link: Link): void {
    this.#links.delete(toKey(link));
    if (link.socket) destroy(link.socket);
    this.#notify();
  }

  /** The sockets end once the goodbye has left. */
  #closeLinks(released: Promise<void>): void {
    const sockets = this.#listReady().map(({ socket }) => socket);
    this.#links.clear();
    void released.then(() => sockets.forEach(destroy));
  }

  #listReady(): { link: Link; socket: NameSocket }[] {
    return [...this.#links.values()].flatMap((link) => (link.socket ? [{ link, socket: link.socket }] : []));
  }

  #settle(delayMs = 0): void {
    this.#asked = undefined;
    this.#isTaken = false;
    const round = ++this.#round;
    this.#findName(() => round !== this.#round, delayMs).catch((error: unknown) => this.#log.error({ err: error }, 'the network name failed'));
  }

  async #findName(isOver: () => boolean, delayMs: number): Promise<void> {
    if (delayMs > 0) await sleep(delayMs);
    if (isOver()) return;
    const { name: wanted, held } = this.#settings.readNetworkName();
    const numbered = Array.from({ length: LAST_NUMBER - 1 }, (_, index) => `${wanted}-${index + 2}`);
    // The one held last first, so that two servers do not swap their names according to which starts first.
    for (const name of new Set([...(held === null ? [] : [held]), wanted, ...numbered])) {
      const isFree = await this.#probe(name, isOver);
      // When a network returns, it starts again.
      if (isOver() || this.#listReady().length === 0) return;
      if (isFree) return this.#hold(name);
      if (this.#held === name) this.#held = undefined;
    }
    this.#isTaken = true;
    this.#log.warn({ name: wanted }, 'every name like this one is used by another machine: none is announced');
    this.#notify();
  }

  /** False as soon as another machine answers for this name. */
  async #probe(name: string, isOver: () => boolean): Promise<boolean> {
    const refused = Promise.withResolvers<'refused'>();
    const asked = { name, refuse: () => refused.resolve('refused') };
    this.#asked = asked;
    let isFree = true;
    for (let count = 0; count < PROBES && isFree && !isOver(); count++) {
      for (const { link, socket } of this.#listReady()) {
        // What is about to be announced: this is how others tell it from a mere question, and answer at once.
        const authorities = [{ name: `${name}.local`, type: 'A', ttl: TTL_S, data: link.address }];
        socket.query({ questions: [{ name: `${name}.local`, type: 'A' }], authorities });
      }
      isFree = (await Promise.race([refused.promise, sleep(PROBE_INTERVAL_MS)])) !== 'refused';
    }
    if (this.#asked === asked) this.#asked = undefined;
    return isFree;
  }

  #hold(name: string): void {
    if (this.#held !== name) this.#log.info({ name: `${name}.local` }, 'announcing the network name');
    this.#held = name;
    this.#notify();
    const round = this.#round;
    this.#announce();
    setTimeout(() => {
      if (round === this.#round) this.#announce();
    }, ANNOUNCE_AGAIN_MS).unref();
    this.#settings.rememberNetworkName(name);
  }

  #announce(): void {
    for (const { link, socket } of this.#listReady()) socket.respond(this.#describe(link, this.#held!));
  }

  async #release(): Promise<void> {
    const name = this.#held;
    this.#round++;
    this.#asked = undefined;
    this.#held = undefined;
    this.#isTaken = false;
    // The name of the machine goes on leading here through avahi.
    if (name === undefined || name === this.#machineName) return;
    const sent = this.#listReady().map(
      ({ link, socket }) =>
        new Promise<void>((resolve) => socket.respond({ answers: [toAddressRecord(name, link.address, 0)] }, undefined, resolve)),
    );
    await Promise.race([Promise.all(sent), sleep(GOODBYE_TIMEOUT_MS)]);
  }

  #answer(link: Link, { id = 0, questions = [], answers = [] }: NamePacket, from: Peer): void {
    const name = this.#held;
    if (name === undefined || this.#asked || !link.socket) return;
    const question = questions.find(
      (asked) => isNamed(asked, name) && (asked.type === 'A' || asked.type === 'ANY' || (asked.type === 'AAAA' && name !== this.#machineName)),
    );
    if (!question) return;
    const isHere = isSameNetwork(link, from.address);

    if (from.port !== MDNS_PORT) {
      // A plain DNS question, as `dig` asks: only the one who asked hears the answer, never someone from elsewhere.
      if (!isHere) return;
      const address = { ...toAddressRecord(name, link.address, DIRECT_TTL_S), flush: false };
      link.socket.respond({ id, questions: [question], answers: question.type === 'AAAA' ? [] : [address] }, from);
      return;
    }
    // It came through another interface, whose socket has the address to give.
    if (!isHere && this.#listReady().some((other) => isSameNetwork(other.link, from.address))) return;
    const isKnown = answers.some((record) => isAddressOf(record, name) && record.data === link.address && (record.ttl ?? 0) >= TTL_S / 2);
    const now = performance.now();
    if (isKnown || now - link.answeredAt < SAME_QUESTION_MS) return;
    link.answeredAt = now;
    link.socket.respond(this.#describe(link, name));
  }

  /**
   * The address, and that there is no IPv6 one, both as answers whatever was asked. Windows asks for the IPv6 address alone: told
   * only that there is none, with the other address as an additional, it gives the name up without asking further (seen with
   * Windows 11). Avahi knows better about its own name.
   */
  #describe(link: Link, name: string): NamePacket {
    const address = toAddressRecord(name, link.address, TTL_S);
    if (name === this.#machineName) return { answers: [address] };
    const onlyAddress = { name: `${name}.local`, type: 'NSEC', ttl: TTL_S, flush: true, data: { nextDomain: `${name}.local`, rrtypes: ['A'] } };
    return { answers: [address, onlyAddress] };
  }

  #hear({ answers = [], additionals = [] }: NamePacket): void {
    const name = this.#asked?.name ?? this.#held;
    if (name === undefined) return;
    const addresses = [...answers, ...additionals].filter((record) => isAddressOf(record, name) && record.ttl !== 0).map(({ data }) => data as string);
    if (addresses.length === 0) return;
    // Its own announcements come back to it, and avahi may answer for the same name with another address of this machine.
    const own = new Set([...this.#links.values()].map((link) => link.address));
    const unknown = addresses.filter((address) => !own.has(address));
    if (unknown.length === 0) return;
    const all = this.#system!.listOwnAddresses();
    const other = unknown.find((address) => !all.includes(address));
    if (other === undefined) return;
    if (this.#asked) this.#asked.refuse();
    else this.#contest(name, other);
  }

  /** Another machine answers for the name held here. */
  #contest(name: string, address: string): void {
    const now = performance.now();
    if (now - this.#contestedAt < CONTEST_PAUSE_MS) return;
    this.#contestedAt = now;
    if (this.#warnedOf !== name) this.#log.warn({ name: `${name}.local`, address }, 'another machine has the same network name');
    this.#warnedOf = name;
    this.#settle(1 + Math.random() * CONTEST_DELAY_MS);
  }

  #notify(): void {
    for (const resolve of this.#waiting.splice(0)) resolve();
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms).unref());

const toKey = ({ address, netmask }: NetworkAddress) => `${address}/${netmask}`;

const toAddressRecord = (name: string, address: string, ttl: number): NameRecord => ({ name: `${name}.local`, type: 'A', ttl, flush: true, data: address });

const isNamed = (record: { name: string }, name: string) => record.name.toLowerCase() === `${name}.local`;

const isAddressOf = (record: NameRecord, name: string) => record.type === 'A' && isNamed(record, name) && typeof record.data === 'string';

const isLoopback = (address: string) => address === '::1' || /^(::ffff:)?127\./.test(address);

const toNumber = (address: string) => address.split('.').reduce((total, part) => total * 256 + Number(part), 0);

const isSameNetwork = ({ address, netmask }: NetworkAddress, other: string) =>
  ((toNumber(address) ^ toNumber(other)) & toNumber(netmask)) === 0;

/** It may be closed already. */
function destroy(socket: NameSocket): void {
  try {
    socket.destroy();
  } catch {
    // Nothing is left to close.
  }
}
