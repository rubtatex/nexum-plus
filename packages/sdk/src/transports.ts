import { isErrorNamed } from './errors.ts';

/** Lists are exported as values so that the server validates against the same ones. */
export const TRANSPORTS = ['serial', 'bluetooth', 'network'] as const;
export type Transport = (typeof TRANSPORTS)[number];

/**
 * - `port_in_use`: another entry, or another program, holds the port;
 * - `port_not_found`: no such port at the moment;
 * - `access_denied`: the system refuses it to the server;
 * - `adapter_unavailable`: no Bluetooth adapter, turned off, or refused to the server;
 * - `device_in_use`: another entry is connected to that Bluetooth device;
 * - `unreachable`: the device was not seen, or refused the connection;
 * - `not_supported`: the device has no such service or characteristic;
 * - `timeout`: it did not answer in time;
 * - `closed`: the link is closed, or was lost meanwhile;
 * - `failed`: anything else.
 */
export const TRANSPORT_ERRORS = [
  'port_in_use',
  'port_not_found',
  'access_denied',
  'adapter_unavailable',
  'device_in_use',
  'unreachable',
  'not_supported',
  'timeout',
  'closed',
  'failed',
] as const;
export type TransportErrorCode = (typeof TRANSPORT_ERRORS)[number];

/**
 * What every transport throws. As an error of a form, `{ code: error.code, message: error.message }` is
 * shown in the language of the user without any translation in the integration.
 */
export class TransportError extends Error {
  override readonly name = 'TransportError';
  readonly code: TransportErrorCode;

  constructor(code: TransportErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }

  /** A community integration comes with its own copy of the SDK: the class of one is not that of the other. */
  static override [Symbol.hasInstance](value: unknown): boolean {
    return this === TransportError ? isErrorNamed('TransportError', value) : super[Symbol.hasInstance](value);
  }
}

/** What an entry or a config flow may use, according to `transports` in its manifest. */
export interface Transports {
  /** Throws when the manifest does not declare `serial`. */
  readonly serial: SerialTransport;
  /** Throws when the manifest does not declare `bluetooth`. */
  readonly bluetooth: BluetoothTransport;
}

/** A link of any kind, as `keepConnected` expects it. */
export interface Link {
  /** Settles once, when the link is closed or lost. The error says why, unless it was closed on purpose. */
  readonly closed: Promise<Error | undefined>;
  /** Never throws, and can be called twice. */
  close(): Promise<void>;
}

// --- Serial

export interface SerialPortInfo {
  /** `/dev/ttyUSB0`, `COM3`. May change each time the device is plugged in. */
  path: string;
  /** Four lower case hexadecimal digits. Absent when the port is not on USB. */
  vendorId?: string;
  productId?: string;
  serialNumber?: string;
  manufacturer?: string;
  /** False when an entry or a flow of this server holds it. */
  isFree: boolean;
}

/** What to keep in the data of an entry: finds the same port again when its path changed. */
export type SerialPortReference = Pick<SerialPortInfo, 'path' | 'vendorId' | 'productId' | 'serialNumber'>;

export interface SerialSettings {
  baudRate: number;
  /** 8 by default. */
  dataBits?: 5 | 6 | 7 | 8;
  /** 1 by default. */
  stopBits?: 1 | 2;
  /** `none` by default. */
  parity?: 'none' | 'even' | 'odd';
  /** False by default. */
  hardwareFlowControl?: boolean;
}

export interface SerialTransport {
  /** Ports present now. Asks nothing to what is behind them. */
  list(): Promise<SerialPortInfo[]>;
  /**
   * Opens a port for this entry or flow alone. Closed by the server at the end of its life if it still is
   * open. Many boards restart when their port is opened: leave them the time.
   */
  open(port: string | SerialPortReference, settings: SerialSettings): Promise<SerialConnection>;
}

export interface SerialConnection extends Link {
  readonly path: string;
  /** Resolves once the system has the bytes. Text is sent as Latin-1. */
  write(data: Uint8Array | string): Promise<void>;
  /** Bytes come in pieces of any size: see `SerialLines` for a text protocol. Returns how to stop. */
  onData(listener: (data: Uint8Array) => void): () => void;
  /** The control lines, which some boards use to restart. */
  setSignals(signals: { dtr?: boolean; rts?: boolean }): Promise<void>;
}

// --- Bluetooth

export interface BluetoothDevice {
  /** The address in lower case hexadecimal without separator, except on macOS which hides addresses. */
  id: string;
  /** Absent until the device says it. */
  name?: string;
  /** Services it announces, as `toUuid` writes them. Few devices announce all those they have. */
  services: string[];
  manufacturer?: { id: number; data: Uint8Array };
  /** Signal strength in dBm: -40 is close, -90 is far. */
  rssi: number;
  isConnectable: boolean;
}

export interface BluetoothTransport {
  /** Looks around for that long. The same scan serves everyone who asks at the same time. */
  scan(durationMs: number): Promise<BluetoothDevice[]>;
  /**
   * Waits until the device is seen, connects and reads its services. Rejects with `unreachable` when it
   * was not seen in time. One connection at a time is being established, so do not retry in a tight loop:
   * use `keepConnected`.
   */
  connect(id: string, options?: BluetoothConnectOptions): Promise<BluetoothConnection>;
}

export interface BluetoothConnectOptions {
  /** How long to wait for the device to be seen. 15 seconds by default. */
  timeoutMs?: number;
}

export interface BluetoothCharacteristic {
  service: string;
  uuid: string;
  canRead: boolean;
  canWrite: boolean;
  canWriteWithoutResponse: boolean;
  canNotify: boolean;
}

/** Operations are sent one after the other, in the order of the calls. Uuids may be written in any form. */
export interface BluetoothConnection extends Link {
  readonly id: string;
  readonly name: string | undefined;
  readonly characteristics: readonly BluetoothCharacteristic[];
  read(service: string, characteristic: string): Promise<Uint8Array>;
  /**
   * With a response by default when the characteristic allows it, which is the only way to know that the
   * device received it.
   */
  write(
    service: string,
    characteristic: string,
    data: Uint8Array,
    options?: { withoutResponse?: boolean },
  ): Promise<void>;
  /** Resolves once the device accepted. Returns how to stop. */
  subscribe(service: string, characteristic: string, listener: (data: Uint8Array) => void): Promise<() => void>;
}

const BLUETOOTH_BASE = '-0000-1000-8000-00805f9b34fb';

/** The one way uuids are written here: `180f`, `0x180F` and the full form all give the same text. */
export function toUuid(uuid: string): string {
  const digits = uuid.toLowerCase().replace(/^0x/, '').replaceAll('-', '');
  if (/^([0-9a-f]{4}|[0-9a-f]{8})$/.test(digits)) return digits.padStart(8, '0') + BLUETOOTH_BASE;
  if (!/^[0-9a-f]{32}$/.test(digits)) throw new TypeError(`"${uuid}" is not a Bluetooth uuid`);
  return digits.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}
