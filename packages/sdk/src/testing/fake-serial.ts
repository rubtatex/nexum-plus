import { findPort } from '../serial-ports.ts';
import {
  TransportError,
  type SerialConnection,
  type SerialPortInfo,
  type SerialPortReference,
  type SerialSettings,
  type SerialTransport,
} from '../transports.ts';
import { FakeLink } from './fake-link.ts';

/** What is at the other end: receives each write, and answers with `port.send`. */
export type SerialPeer = (data: Uint8Array, port: FakeSerialPort) => void;

/** A peer that speaks in lines: gives the reply to each one, or undefined to stay silent. */
export function answerLines(
  answer: (line: string) => string | undefined,
  { separator = '\n', ending = separator }: { separator?: string; ending?: string } = {},
): SerialPeer {
  let received = '';
  return (data, port) => {
    received += Buffer.from(data).toString('latin1');
    const lines = received.split(separator);
    received = lines.pop() ?? '';
    for (const line of lines) {
      const reply = answer(line);
      if (reply !== undefined) port.send(reply + ending);
    }
  };
}

/** A port and the device behind it. */
export class FakeSerialPort {
  readonly info: Omit<SerialPortInfo, 'isFree'>;
  /** Replace it at any time. */
  peer: SerialPeer;
  /** Everything written to it, one element per write. */
  readonly written: Buffer[] = [];
  /** Of the last opening. */
  settings: SerialSettings | undefined;
  signals: { dtr?: boolean; rts?: boolean } = {};
  /** Set it to make every write fail. */
  writeError: Error | undefined;
  link: FakeLink | undefined;
  readonly #listeners = new Set<(data: Uint8Array) => void>();

  constructor(info: Omit<SerialPortInfo, 'isFree'>, peer: SerialPeer) {
    this.info = info;
    this.peer = peer;
  }

  get isOpen(): boolean {
    return this.link?.isOpen ?? false;
  }

  /** The device sends this. */
  send(data: Uint8Array | string): void {
    if (!this.isOpen) return;
    for (const listener of this.#listeners) listener(toBuffer(data));
  }

  /** For `FakeSerial`. */
  open(settings: SerialSettings): SerialConnection {
    if (this.isOpen) throw new TransportError('port_in_use', `${this.info.path} is in use`);
    this.settings = settings;
    this.#listeners.clear();
    const link = (this.link = new FakeLink());
    return {
      path: this.info.path,
      closed: link.closed,
      close: () => link.close(),
      write: async (data) => {
        if (!link.isOpen) throw new TransportError('closed', 'The port is closed');
        if (this.writeError) throw this.writeError;
        const bytes = toBuffer(data);
        this.written.push(bytes);
        this.peer(bytes, this);
      },
      onData: (listener) => {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
      },
      setSignals: async (signals) => {
        this.signals = { ...this.signals, ...signals };
      },
    };
  }
}

/** Serial ports that only exist in memory. */
export class FakeSerial implements SerialTransport {
  readonly ports = new Map<string, FakeSerialPort>();

  /** Adds a port. Without a peer, nothing answers. */
  plug(info: Omit<SerialPortInfo, 'isFree'>, peer: SerialPeer = () => {}): FakeSerialPort {
    const port = new FakeSerialPort(info, peer);
    this.ports.set(info.path, port);
    return port;
  }

  /** Pulls the cable. */
  unplug(path: string): void {
    const port = this.ports.get(path);
    this.ports.delete(path);
    port?.link?.lose(new TransportError('closed', `${path} disappeared`));
  }

  async list(): Promise<SerialPortInfo[]> {
    return [...this.ports.values()].map(({ info, isOpen }) => ({ ...info, isFree: !isOpen }));
  }

  async open(wanted: string | SerialPortReference, settings: SerialSettings): Promise<SerialConnection> {
    const found = findPort(await this.list(), wanted);
    const port = found && this.ports.get(found.path);
    if (!port) throw new TransportError('port_not_found', 'No such port');
    return port.open(settings);
  }
}

function toBuffer(data: Uint8Array | string): Buffer {
  return typeof data === 'string' ? Buffer.from(data, 'latin1') : Buffer.from(data);
}
