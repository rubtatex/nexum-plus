import {
  toUuid,
  TransportError,
  type BluetoothCharacteristic,
  type BluetoothConnection,
  type BluetoothDevice,
} from '@nexumplus/sdk';
import type { Characteristic, Noble, Peripheral, ServicesAndCharacteristics } from '@stoprocent/noble';
import type { BluetoothHardware } from './hardware.ts';
import { within } from './timeout.ts';

/** From the first use to an adapter that says it is on. */
const START_TIMEOUT_MS = 5_000;
const CONNECT_TIMEOUT_MS = 10_000;
const OPERATION_TIMEOUT_MS = 5_000;
const DISCONNECT_TIMEOUT_MS = 1_000;
const RESTART_SCAN_MS = 1_000;
/** Most devices change address several times an hour: those not seen for that long are forgotten. */
const FORGET_AFTER_MS = 5 * 60_000;

/** `withBindings` is what the package adds to its default instance, which is never started here. */
type NobleModule = { default: Noble & { withBindings: () => Noble } };

/** The adapter of this machine: the first one on Linux, reached without going through BlueZ. */
export class SystemBluetooth implements BluetoothHardware {
  #noble: Noble | undefined;
  readonly #seen = new Map<string, { peripheral: Peripheral; at: number }>();
  #onDiscover: ((peripheral: Peripheral) => void) | undefined;
  #restartTimer: NodeJS.Timeout | undefined;

  async start(onFailure: (error: Error) => void): Promise<void> {
    let noble: Noble | undefined;
    try {
      const module = (await import('@stoprocent/noble')) as unknown as NobleModule;
      // A new one each time: once stopped, an instance cannot be started again.
      noble = module.default.withBindings();
      startBindings(noble);
      await waitUntilOn(noble);
    } catch (error) {
      stopBindings(noble);
      if (error instanceof TransportError) throw error;
      throw new TransportError('adapter_unavailable', messageOf(error), { cause: error });
    }
    this.#noble = noble;
    noble.on('stateChange', (state) => {
      if (state !== 'poweredOn') onFailure(new TransportError('adapter_unavailable', describeState(state)));
    });
    noble.on('scanStop', () => this.#resumeScan());
  }

  async stop(): Promise<void> {
    clearTimeout(this.#restartTimer);
    const noble = this.#noble;
    this.#noble = undefined;
    this.#onDiscover = undefined;
    this.#seen.clear();
    stopBindings(noble);
  }

  async startScan(onSeen: (device: BluetoothDevice) => void): Promise<void> {
    const noble = this.#require();
    this.#onDiscover = (peripheral) => {
      this.#seen.set(peripheral.id, { peripheral, at: performance.now() });
      onSeen(toDevice(peripheral));
    };
    noble.on('discover', this.#onDiscover);
    try {
      // With duplicates: the name often comes in a later packet than the first.
      await within(OPERATION_TIMEOUT_MS, noble.startScanningAsync([], true));
    } catch (error) {
      noble.removeListener('discover', this.#onDiscover);
      this.#onDiscover = undefined;
      throw new TransportError('adapter_unavailable', messageOf(error), { cause: error });
    }
  }

  async stopScan(): Promise<void> {
    const noble = this.#require();
    clearTimeout(this.#restartTimer);
    if (this.#onDiscover) noble.removeListener('discover', this.#onDiscover);
    this.#onDiscover = undefined;
    // Not being told that it stopped must not prevent what comes next.
    await within(OPERATION_TIMEOUT_MS, noble.stopScanningAsync()).catch(() => {});
    this.#forgetOld(noble);
  }

  async connect(id: string): Promise<BluetoothConnection> {
    const peripheral = this.#seen.get(id)?.peripheral;
    if (!peripheral) throw new TransportError('unreachable', 'The device was not found');
    try {
      await within(CONNECT_TIMEOUT_MS, peripheral.connectAsync());
    } catch (error) {
      peripheral.cancelConnect();
      throw new TransportError('unreachable', messageOf(error), { cause: error });
    }
    try {
      const found = await within(CONNECT_TIMEOUT_MS, peripheral.discoverAllServicesAndCharacteristicsAsync());
      return new NobleConnection(peripheral, found);
    } catch (error) {
      await disconnect(peripheral);
      throw new TransportError('unreachable', messageOf(error), { cause: error });
    }
  }

  /** Another program may stop the scan. */
  #resumeScan(): void {
    if (!this.#onDiscover) return;
    clearTimeout(this.#restartTimer);
    this.#restartTimer = setTimeout(() => {
      if (this.#onDiscover) this.#noble?.startScanningAsync([], true).catch(() => {});
    }, RESTART_SCAN_MS);
  }

  #forgetOld(noble: Noble): void {
    // The library keeps every device ever seen, and has no public way to forget one.
    const { _cleanupPeriperals: forget } = noble as unknown as { _cleanupPeriperals?: (id: string) => void };
    for (const [id, { peripheral, at }] of this.#seen) {
      if (peripheral.state !== 'disconnected' || performance.now() - at < FORGET_AFTER_MS) continue;
      this.#seen.delete(id);
      forget?.call(noble, id);
    }
  }

  #require(): Noble {
    if (!this.#noble) throw new TransportError('adapter_unavailable', 'Bluetooth is not started');
    return this.#noble;
  }
}

class NobleConnection implements BluetoothConnection {
  readonly id: string;
  readonly name: string | undefined;
  readonly characteristics: readonly BluetoothCharacteristic[];
  readonly closed: Promise<Error | undefined>;
  readonly #peripheral: Peripheral;
  readonly #native = new Map<string, Characteristic>();
  readonly #listenerCounts = new Map<Characteristic, number>();
  #isClosed = false;
  #isClosing = false;
  /** The library mixes up the outcomes of two writes to one characteristic. */
  #turn: Promise<unknown> = Promise.resolve();

  constructor(peripheral: Peripheral, { services }: ServicesAndCharacteristics) {
    this.id = peripheral.id;
    this.name = peripheral.advertisement.localName || undefined;
    this.#peripheral = peripheral;
    const characteristics: BluetoothCharacteristic[] = [];
    for (const service of services) {
      for (const native of service.characteristics ?? []) {
        const { properties } = native;
        const described = {
          service: toUuid(service.uuid),
          uuid: toUuid(native.uuid),
          canRead: properties.includes('read'),
          canWrite: properties.includes('write'),
          canWriteWithoutResponse: properties.includes('writeWithoutResponse'),
          canNotify: properties.includes('notify') || properties.includes('indicate'),
        };
        characteristics.push(described);
        this.#native.set(`${described.service} ${described.uuid}`, native);
      }
    }
    this.characteristics = characteristics;
    this.closed = new Promise((resolve) => {
      peripheral.once('disconnect', (reason) => {
        this.#isClosed = true;
        for (const native of this.#listenerCounts.keys()) native.removeAllListeners('data');
        resolve(this.#isClosing ? undefined : new TransportError('closed', `The link was lost (${reason})`));
      });
      // Lost while its services were being read.
      if (peripheral.state !== 'connected') {
        this.#isClosed = true;
        resolve(new TransportError('closed', 'The link was lost'));
      }
    });
  }

  async close(): Promise<void> {
    if (this.#isClosed) return;
    this.#isClosing = true;
    await disconnect(this.#peripheral);
    // Should the library never say so, whoever waits for `closed` is freed all the same.
    if (!this.#isClosed) this.#peripheral.emit('disconnect', 'closed');
  }

  read(service: string, characteristic: string): Promise<Uint8Array> {
    return this.#run(service, characteristic, (native) => {
      if (!native.properties.includes('read')) throw notSupported(characteristic);
      return native.readAsync();
    });
  }

  write(
    service: string,
    characteristic: string,
    data: Uint8Array,
    options: { withoutResponse?: boolean } = {},
  ): Promise<void> {
    // Copied at once: the caller may reuse its buffer while this one waits for its turn.
    const bytes = Buffer.from(data);
    return this.#run(service, characteristic, (native) => {
      const canRespond = native.properties.includes('write');
      const withoutResponse = options.withoutResponse ?? !canRespond;
      if (withoutResponse ? !native.properties.includes('writeWithoutResponse') : !canRespond) {
        throw notSupported(characteristic);
      }
      return native.writeAsync(bytes, withoutResponse);
    });
  }

  async subscribe(
    service: string,
    characteristic: string,
    listener: (data: Uint8Array) => void,
  ): Promise<() => void> {
    return this.#run(service, characteristic, async (native) => {
      if (!native.properties.includes('notify') && !native.properties.includes('indicate')) {
        throw notSupported(characteristic);
      }
      // What a read gives comes here too.
      const onData = (data: Buffer, isNotification: boolean) => {
        if (isNotification) listener(data);
      };
      native.on('data', onData);
      try {
        await native.subscribeAsync();
      } catch (error) {
        native.removeListener('data', onData);
        throw error;
      }
      this.#listenerCounts.set(native, (this.#listenerCounts.get(native) ?? 0) + 1);
      let isSubscribed = true;
      return () => {
        if (!isSubscribed) return;
        isSubscribed = false;
        native.removeListener('data', onData);
        const left = (this.#listenerCounts.get(native) ?? 1) - 1;
        this.#listenerCounts.set(native, left);
        if (left > 0 || this.#isClosed) return;
        this.#run(service, characteristic, async () => {
          if (this.#listenerCounts.get(native) === 0) await native.unsubscribeAsync();
        }).catch(() => {});
      };
    });
  }

  #run<T>(service: string, characteristic: string, work: (native: Characteristic) => Promise<T>): Promise<T> {
    const turn = this.#turn.then(async () => {
      if (this.#isClosed) throw new TransportError('closed', 'The link is closed');
      const native = this.#native.get(`${toUuid(service)} ${toUuid(characteristic)}`);
      if (!native) throw notSupported(characteristic);
      try {
        return await within(OPERATION_TIMEOUT_MS, work(native));
      } catch (error) {
        if (error instanceof TransportError) throw error;
        const code = this.#peripheral.state === 'connected' ? 'failed' : 'closed';
        throw new TransportError(code, messageOf(error), { cause: error });
      }
    });
    this.#turn = turn.catch(() => {});
    return turn;
  }
}

/** Reading the state is what starts the library, and what throws here rather than later when it cannot. */
function startBindings(noble: Noble): void {
  const before = process.listeners('SIGINT');
  void noble.state;
  // On Linux it ends the process on Ctrl+C, before devices are made safe.
  for (const listener of process.listeners('SIGINT')) {
    if (!before.includes(listener)) process.removeListener('SIGINT', listener);
  }
}

function stopBindings(noble: Noble | undefined): void {
  if (!noble) return;
  noble.removeAllListeners('stateChange');
  noble.removeAllListeners('scanStop');
  noble.removeAllListeners('discover');
  try {
    noble.stop();
  } catch {
    // It was not started, or its adapter is gone.
  }
}

async function waitUntilOn(noble: Noble): Promise<void> {
  if (noble.state === 'poweredOn') return;
  await new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      noble.removeListener('stateChange', onState);
      if (error) reject(error);
      else resolve();
    };
    const onState = (state: string) => {
      if (state === 'poweredOn') finish();
      // It may go through these on its way.
      else if (state !== 'unknown' && state !== 'resetting') {
        finish(new TransportError('adapter_unavailable', describeState(state)));
      }
    };
    const timer = setTimeout(
      () => finish(new TransportError('adapter_unavailable', 'No Bluetooth adapter answered')),
      START_TIMEOUT_MS,
    );
    noble.on('stateChange', onState);
    // It may have changed before anyone listened.
    onState(noble.state);
  });
}

function describeState(state: string): string {
  switch (state) {
    case 'poweredOff':
      return 'Bluetooth is turned off';
    case 'unauthorized':
      return 'The server may not use Bluetooth';
    default:
      return `No usable Bluetooth adapter (${state})`;
  }
}

async function disconnect(peripheral: Peripheral): Promise<void> {
  if (peripheral.state === 'disconnected') return;
  await within(DISCONNECT_TIMEOUT_MS, peripheral.disconnectAsync()).catch(() => {});
}

export function toDevice({ id, advertisement, rssi, connectable }: Peripheral): BluetoothDevice {
  const { localName, serviceUuids, manufacturerData } = advertisement;
  const name = localName?.replaceAll('\0', '').trim();
  return {
    id,
    ...(name && { name }),
    services: (serviceUuids ?? []).map(toUuid),
    // The first two bytes are the number of the company.
    ...(manufacturerData?.length >= 2 && {
      manufacturer: { id: manufacturerData.readUInt16LE(0), data: manufacturerData.subarray(2) },
    }),
    rssi,
    isConnectable: connectable,
  };
}

function notSupported(characteristic: string): TransportError {
  return new TransportError('not_supported', `The device does not offer this use of ${characteristic}`);
}

/** The library sometimes rejects with plain text. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
