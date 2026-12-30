import {
  toUuid,
  TransportError,
  type BluetoothCharacteristic,
  type BluetoothConnection,
  type BluetoothDevice,
  type BluetoothTransport,
} from '../transports.ts';
import { FakeLink } from './fake-link.ts';

export interface FakeCharacteristic {
  service: string;
  uuid: string;
  /** What a read gives. Without it, it cannot be read. */
  value?: Uint8Array;
  write?: 'with response' | 'without response' | 'both';
  canNotify?: boolean;
}

export interface FakePeripheralOptions extends Partial<Omit<BluetoothDevice, 'id'>> {
  id: string;
  characteristics?: FakeCharacteristic[];
}

export interface FakeWrite {
  service: string;
  characteristic: string;
  data: Buffer;
  withoutResponse: boolean;
}

/** A device and what it offers. Uuids may be written in any form, and are given back by `toUuid`. */
export class FakePeripheral {
  readonly device: BluetoothDevice;
  readonly characteristics: readonly BluetoothCharacteristic[];
  readonly values = new Map<string, Uint8Array>();
  readonly writes: FakeWrite[] = [];
  /** What the device does with a write. It may call `notify`; what it throws makes the write fail. */
  onWrite: (write: FakeWrite) => void | Promise<void> = () => {};
  /** False: it is neither seen nor connected to any more. The present link stays: see `lose`. */
  isInRange = true;
  /** Set it to refuse connections. */
  connectError: Error | undefined;
  link: FakeLink | undefined;
  readonly #listeners = new Map<string, Set<(data: Uint8Array) => void>>();

  constructor({ characteristics = [], ...device }: FakePeripheralOptions) {
    this.device = {
      rssi: -60,
      isConnectable: true,
      ...device,
      services: (device.services ?? []).map(toUuid),
    };
    this.characteristics = characteristics.map(({ service, uuid, value, write, canNotify = false }) => {
      if (value) this.values.set(keyOf(service, uuid), value);
      return {
        service: toUuid(service),
        uuid: toUuid(uuid),
        canRead: value !== undefined,
        canWrite: write === 'with response' || write === 'both',
        canWriteWithoutResponse: write === 'without response' || write === 'both',
        canNotify,
      };
    });
  }

  get isConnected(): boolean {
    return this.link?.isOpen ?? false;
  }

  isSubscribed(service: string, characteristic: string): boolean {
    return (this.#listeners.get(keyOf(service, characteristic))?.size ?? 0) > 0;
  }

  /** The device sends this to whoever subscribed. */
  notify(service: string, characteristic: string, data: Uint8Array): void {
    if (!this.isConnected) return;
    for (const listener of this.#listeners.get(keyOf(service, characteristic)) ?? []) listener(Buffer.from(data));
  }

  /** The link is lost, as when the device is turned off. */
  lose(): void {
    this.link?.lose(new TransportError('closed', 'The link was lost'));
  }

  /** For `FakeBluetooth`. */
  connect(): BluetoothConnection {
    if (this.connectError) throw this.connectError;
    if (this.isConnected) throw new TransportError('unreachable', 'Already connected');
    this.#listeners.clear();
    const link = (this.link = new FakeLink());
    const find = (service: string, uuid: string, isUsable: (found: BluetoothCharacteristic) => boolean) => {
      if (!link.isOpen) throw new TransportError('closed', 'The link is closed');
      const found = this.characteristics.find(
        (candidate) => candidate.service === toUuid(service) && candidate.uuid === toUuid(uuid),
      );
      if (!found || !isUsable(found)) throw new TransportError('not_supported', `No such use of ${uuid}`);
      return found;
    };
    return {
      id: this.device.id,
      name: this.device.name,
      characteristics: this.characteristics,
      closed: link.closed,
      close: () => link.close(),
      read: async (service, uuid) => {
        find(service, uuid, ({ canRead }) => canRead);
        return Buffer.from(this.values.get(keyOf(service, uuid)) ?? []);
      },
      write: async (service, uuid, data, options = {}) => {
        const found = find(service, uuid, (found) => found.canWrite || found.canWriteWithoutResponse);
        const withoutResponse = options.withoutResponse ?? !found.canWrite;
        if (withoutResponse ? !found.canWriteWithoutResponse : !found.canWrite) {
          throw new TransportError('not_supported', `${uuid} cannot be written that way`);
        }
        const write = { service: found.service, characteristic: found.uuid, data: Buffer.from(data), withoutResponse };
        this.writes.push(write);
        await this.onWrite(write);
      },
      subscribe: async (service, uuid, listener) => {
        find(service, uuid, ({ canNotify }) => canNotify);
        const key = keyOf(service, uuid);
        const listeners = this.#listeners.get(key) ?? new Set();
        this.#listeners.set(key, listeners.add(listener));
        return () => listeners.delete(listener);
      },
    };
  }
}

/**
 * Bluetooth that only exists in memory: gives it to an integration, or to a test server in place of the
 * adapter.
 */
export class FakeBluetooth implements BluetoothTransport {
  readonly peripherals = new Map<string, FakePeripheral>();
  /** False: no adapter, or turned off before the server started. */
  isAvailable = true;
  isStarted = false;
  #onSeen: ((device: BluetoothDevice) => void) | undefined;
  #onFailure: ((error: Error) => void) | undefined;

  /** Puts a device in range. */
  add(options: FakePeripheralOptions): FakePeripheral {
    const peripheral = new FakePeripheral(options);
    this.peripherals.set(options.id, peripheral);
    this.announce(peripheral);
    return peripheral;
  }

  /** The device is seen once more. */
  announce(peripheral: FakePeripheral): void {
    if (peripheral.isInRange) this.#onSeen?.({ ...peripheral.device });
  }

  /** Someone turns Bluetooth off. */
  turnOff(): void {
    this.isAvailable = false;
    this.#onSeen = undefined;
    for (const peripheral of this.peripherals.values()) peripheral.lose();
    this.#onFailure?.(unavailable());
  }

  // --- As an integration sees it

  /** Does not wait: what is in range is there at once. */
  async scan(): Promise<BluetoothDevice[]> {
    if (!this.isAvailable) throw unavailable();
    return [...this.peripherals.values()].filter(({ isInRange }) => isInRange).map(({ device }) => ({ ...device }));
  }

  async connect(id: string): Promise<BluetoothConnection> {
    if (!this.isAvailable) throw unavailable();
    // Most adapters cannot do both: the server must have paused its scan.
    if (this.#onSeen) throw new TransportError('failed', 'Connecting while scanning');
    const peripheral = this.peripherals.get(id);
    if (!peripheral?.isInRange) throw new TransportError('unreachable', 'The device was not found');
    return peripheral.connect();
  }

  // --- As the server sees its adapter

  get isScanning(): boolean {
    return this.#onSeen !== undefined;
  }

  async start(onFailure: (error: Error) => void): Promise<void> {
    if (!this.isAvailable) throw unavailable();
    this.isStarted = true;
    this.#onFailure = onFailure;
  }

  async stop(): Promise<void> {
    this.isStarted = false;
    this.#onSeen = undefined;
    this.#onFailure = undefined;
  }

  async startScan(onSeen: (device: BluetoothDevice) => void): Promise<void> {
    this.#onSeen = onSeen;
    for (const peripheral of this.peripherals.values()) this.announce(peripheral);
  }

  async stopScan(): Promise<void> {
    this.#onSeen = undefined;
  }
}

const keyOf = (service: string, characteristic: string) => `${toUuid(service)} ${toUuid(characteristic)}`;

const unavailable = () => new TransportError('adapter_unavailable', 'Bluetooth is not available');
