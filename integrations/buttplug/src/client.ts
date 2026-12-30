import { connect as connectTcp } from 'node:net';
import { TransportError } from '@nexumplus/sdk';
import { parseToy, SPEC_V3 } from './spec-v3.ts';
import { SPEC_V4 } from './spec-v4.ts';
import { toFields, toInteger, toText, type Dialect, type Fields, type Message, type Reading, type Toy } from './toy.ts';

const CLIENT_NAME = 'Nexum+';
const HANDSHAKE_TIMEOUT_MS = 5_000;
/** Longer than the server waits for a command, which then knows that nobody can tell what happened. */
const REQUEST_TIMEOUT_MS = 10_000;
/** When the server wants no ping, a lost network would go unnoticed otherwise. */
const CHECK_INTERVAL_MS = 30_000;
/** Intiface takes one client at a time, and needs a moment before the next. */
const REOPEN_DELAY_MS = 250;
const REOPEN_ATTEMPTS = 12;

/** Something answers, but not what is expected. */
export class HandshakeError extends Error {
  override readonly name = 'HandshakeError';
  readonly code: 'not_buttplug' | 'version_refused';

  constructor(code: 'not_buttplug' | 'version_refused', message: string) {
    super(message);
    this.code = code;
  }
}

interface Pending {
  resolve: (reply: { name: string; fields: Fields }) => void;
  reject: (error: Error) => void;
}

export interface ClientEvents {
  /** Every toy the server has, each time one comes or goes. */
  onToys: (toys: Toy[]) => void;
  onReading: (reading: Reading) => void;
  onScanningFinished: () => void;
}

/** A link to a Buttplug server, once both agreed on a version. */
export class ButtplugClient {
  readonly dialect: Dialect;
  /** Settles once, when the link is closed or lost. The error says why, unless it was closed on purpose. */
  readonly closed: Promise<Error | undefined>;
  events: ClientEvents | undefined;
  readonly #socket: WebSocket;
  readonly #pending = new Map<number, Pending>();
  readonly #settleClosed: (error: Error | undefined) => void;
  #toys = new Map<number, Toy>();
  #lastId = 0;
  #isOpen = true;
  #keepAlive: NodeJS.Timeout | undefined;

  /** The socket must be open. */
  constructor(socket: WebSocket, dialect: Dialect) {
    this.#socket = socket;
    this.dialect = dialect;
    const { promise, resolve } = Promise.withResolvers<Error | undefined>();
    this.closed = promise;
    this.#settleClosed = resolve;
    socket.addEventListener('message', ({ data }) => this.#receive(data));
    socket.addEventListener('close', () => this.#end(new TransportError('closed', 'Intiface closed the connection')));
  }

  /** Agrees on the version. Must come first. */
  async greet(): Promise<void> {
    let reply: { name: string; fields: Fields };
    try {
      reply = await this.#ask(this.dialect.hello(CLIENT_NAME), HANDSHAKE_TIMEOUT_MS);
    } catch (error) {
      if (error instanceof TransportError && error.code === 'timeout') {
        throw new HandshakeError('not_buttplug', 'It does not answer like a Buttplug server');
      }
      throw error;
    }
    const { name, fields } = reply;
    if (name !== 'ServerInfo') throw new HandshakeError('not_buttplug', `Unexpected answer: ${name.slice(0, 64)}`);
    if (!this.dialect.isAccepted(fields)) throw new HandshakeError('version_refused', 'It speaks another version');
    this.#startKeepAlive(toInteger(fields.MaxPingTime) ?? 0);
  }

  /** Resolves once the server has taken the message, and rejects if it refuses it. */
  async request(message: Message, timeoutMs = REQUEST_TIMEOUT_MS): Promise<{ name: string; fields: Fields }> {
    return this.#ask(message, timeoutMs);
  }

  /** `onToys` is called with the answer. */
  async refresh(): Promise<void> {
    await this.request(['RequestDeviceList', {}]);
  }

  /** The server stops every toy when its client leaves. */
  close(): void {
    this.#end(undefined);
  }

  #ask([name, fields]: Message, timeoutMs: number): Promise<{ name: string; fields: Fields }> {
    if (!this.#isOpen) return Promise.reject(new TransportError('closed', 'Not connected to Intiface'));
    // 0 is for what the server says by itself.
    const id = (this.#lastId = (this.#lastId % 0xffff_ffff) + 1);
    const { promise, resolve, reject } = Promise.withResolvers<{ name: string; fields: Fields }>();
    const timer = setTimeout(() => reject(new TransportError('timeout', 'Intiface did not answer in time')), timeoutMs);
    this.#pending.set(id, { resolve, reject });
    this.#socket.send(JSON.stringify([{ [name]: { Id: id, ...fields } }]));
    return promise.finally(() => {
      clearTimeout(timer);
      this.#pending.delete(id);
    });
  }

  #receive(data: unknown): void {
    let messages: unknown;
    try {
      messages = JSON.parse(String(data));
    } catch {
      messages = undefined;
    }
    if (!Array.isArray(messages)) {
      this.#end(new HandshakeError('not_buttplug', 'It does not speak the Buttplug protocol'));
      return;
    }
    for (const message of messages) {
      for (const [name, fields] of Object.entries(toFields(message))) this.#handle(name, toFields(fields));
    }
  }

  #handle(name: string, fields: Fields): void {
    this.#follow(name, fields);
    const id = toInteger(fields.Id) ?? 0;
    // A message the server could not read is refused without its number. The first one is alone.
    const pending = this.#pending.get(id) ?? (name === 'Error' && this.#lastId === 1 ? this.#pending.get(1) : undefined);
    if (!pending) return;
    if (name !== 'Error') pending.resolve({ name, fields });
    else if (this.#lastId === 1) pending.reject(new HandshakeError('version_refused', toText(fields.ErrorMessage)));
    else pending.reject(new TransportError('failed', `Intiface refused: ${toText(fields.ErrorMessage)}`));
  }

  #follow(name: string, fields: Fields): void {
    switch (name) {
      case 'DeviceList':
        this.#toys = new Map(this.dialect.parseList(fields).map((toy) => [toy.index, toy]));
        break;
      // Version 4 sends the whole list again instead of these two.
      case 'DeviceAdded': {
        const toy = parseToy(fields);
        if (toy) this.#toys.set(toy.index, toy);
        break;
      }
      case 'DeviceRemoved':
        this.#toys.delete(toInteger(fields.DeviceIndex) ?? -1);
        break;
      case 'ScanningFinished':
        this.events?.onScanningFinished();
        return;
      default: {
        const reading = this.dialect.parseReading(name, fields);
        if (reading) this.events?.onReading(reading);
        return;
      }
    }
    this.events?.onToys([...this.#toys.values()]);
  }

  /** A server that asks for pings stops every toy when one is late. It refuses them when it does not ask. */
  #startKeepAlive(maxPingTimeMs: number): void {
    const [message, intervalMs]: [Message, number] =
      maxPingTimeMs > 0
        ? [['Ping', {}], Math.max(1, Math.floor(maxPingTimeMs / 3))]
        : [['RequestDeviceList', {}], CHECK_INTERVAL_MS];
    this.#keepAlive = setInterval(() => {
      this.request(message).catch((error: Error) => this.#end(error));
    }, intervalMs);
  }

  #end(error: Error | undefined): void {
    if (!this.#isOpen) return;
    this.#isOpen = false;
    clearInterval(this.#keepAlive);
    this.events = undefined;
    this.#socket.close();
    for (const { reject } of this.#pending.values()) reject(error ?? new TransportError('closed', 'Disconnected'));
    this.#settleClosed(error);
  }
}

/** Version 4 first, then 3 for an older Intiface. Throws a `TransportError` or a `HandshakeError`. */
export async function connect(address: string, signal: AbortSignal): Promise<ButtplugClient> {
  try {
    return await open(address, SPEC_V4, signal);
  } catch (error) {
    const isOlder =
      (error instanceof HandshakeError && error.code === 'version_refused') ||
      (error instanceof TransportError && error.code === 'closed');
    if (!isOlder || signal.aborted) throw error;
  }
  for (let attempt = 1; ; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, REOPEN_DELAY_MS));
    try {
      return await open(address, SPEC_V3, signal);
    } catch (error) {
      const isStillClosing = error instanceof TransportError && error.code === 'unreachable';
      if (isStillClosing && attempt < REOPEN_ATTEMPTS && !signal.aborted) continue;
      if (error instanceof TransportError && error.code === 'closed' && !signal.aborted) {
        throw new HandshakeError('not_buttplug', 'It hangs up on a Buttplug client');
      }
      throw error;
    }
  }
}

async function open(address: string, dialect: Dialect, signal: AbortSignal): Promise<ButtplugClient> {
  const client = new ButtplugClient(await openSocket(address, signal), dialect);
  const abort = () => client.close();
  signal.addEventListener('abort', abort);
  try {
    await client.greet();
    return client;
  } catch (error) {
    client.close();
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function openSocket(address: string, signal: AbortSignal): Promise<WebSocket> {
  if (signal.aborted) throw new TransportError('closed', 'Cancelled');
  const socket = new WebSocket(address);
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const fail = () => resolve(false);
  const timer = setTimeout(fail, HANDSHAKE_TIMEOUT_MS);
  signal.addEventListener('abort', fail);
  socket.addEventListener('open', () => resolve(true));
  socket.addEventListener('error', fail);
  socket.addEventListener('close', fail);
  const isOpen = await promise;
  clearTimeout(timer);
  signal.removeEventListener('abort', fail);
  if (isOpen && !signal.aborted) return socket;
  socket.close();
  if (signal.aborted) throw new TransportError('closed', 'Cancelled');
  // The browser API never says why.
  if (await isListening(address)) throw new HandshakeError('not_buttplug', 'It does not accept WebSocket connections');
  throw new TransportError('unreachable', 'Nothing answers at this address');
}

function isListening(address: string): Promise<boolean> {
  const { hostname, port, protocol } = new URL(address);
  return new Promise((resolve) => {
    const socket = connectTcp({
      host: hostname.replace(/^\[|\]$/g, ''),
      port: Number(port) || (protocol === 'wss:' ? 443 : 80),
      timeout: 2_000,
    });
    const finish = (isOpen: boolean) => {
      socket.destroy();
      resolve(isOpen);
    };
    socket.on('connect', () => finish(true));
    socket.on('error', () => finish(false));
    socket.on('timeout', () => finish(false));
  });
}
