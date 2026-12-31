import { EventEmitter } from 'node:events';
import type { Noble } from '@stoprocent/noble';
import { describe, expect, it, vi } from 'vitest';
import { fromLibrary, SystemBluetooth } from '../src/transports/system-bluetooth.ts';

/** As much of the library as the adapter uses, with the socket its Linux part reads from a thread. */
class FakeNoble extends EventEmitter {
  stop = vi.fn();
  socketStart = vi.fn();
  forget = vi.fn();
  isScanning = false;
  _bindings: { _hci: { _bound: boolean; _socket: { start: () => void } } };
  _cleanupPeriperals = (id?: string): void => void this.forget(id);
  #state: string;

  constructor(state: string, { isBound = true } = {}) {
    super();
    this.#state = state;
    this._bindings = { _hci: { _bound: isBound, _socket: { start: this.socketStart } } };
  }

  get state(): string {
    return this.#state;
  }

  change(state: string): void {
    this.#state = state;
    this.emit('stateChange', state);
  }

  async startScanningAsync(): Promise<void> {
    this.isScanning = true;
  }

  async stopScanningAsync(): Promise<void> {
    this.isScanning = false;
  }
}

function setUp(...instances: FakeNoble[]) {
  const left = [...instances];
  const create = vi.fn(async () => left.shift() as unknown as Noble);
  return { bluetooth: new SystemBluetooth({ create }), create };
}

describe('The Bluetooth adapter of the machine', () => {
  it('keeps one instance of the library and never stops it', async () => {
    const noble = new FakeNoble('poweredOn');
    const { bluetooth, create } = setUp(noble);
    const onFailure = vi.fn();

    await bluetooth.start(onFailure);
    await bluetooth.startScan(() => {});
    await bluetooth.stop();
    expect(noble.isScanning).toBe(false);
    // Everything it had seen is forgotten: nothing else would ever free it.
    expect(noble.forget).toHaveBeenCalledWith(undefined);
    await bluetooth.start(onFailure);
    await bluetooth.stop();

    expect(create).toHaveBeenCalledTimes(1);
    expect(noble.stop).not.toHaveBeenCalled();
    for (const event of ['stateChange', 'scanStop', 'discover']) expect(noble.listenerCount(event)).toBe(0);
  });

  it('never lets the library start its socket a second time', async () => {
    const noble = new FakeNoble('poweredOn');
    const { bluetooth } = setUp(noble);
    await bluetooth.start(() => {});
    // What the library does when an adapter comes back on.
    noble._bindings._hci._socket.start();
    expect(noble.socketStart).not.toHaveBeenCalled();
  });

  it('waits for an adapter that is off with the same instance', async () => {
    const noble = new FakeNoble('poweredOff');
    const { bluetooth, create } = setUp(noble);
    await expect(bluetooth.start(() => {})).rejects.toMatchObject({
      code: 'adapter_unavailable',
      message: 'Bluetooth is turned off',
    });
    await expect(bluetooth.start(() => {})).rejects.toMatchObject({ code: 'adapter_unavailable' });
    noble.change('poweredOn');
    await bluetooth.start(() => {});

    expect(create).toHaveBeenCalledTimes(1);
    expect(noble.stop).not.toHaveBeenCalled();
  });

  it('reports an adapter that goes off, and only while it is started', async () => {
    const noble = new FakeNoble('poweredOn');
    const { bluetooth } = setUp(noble);
    const onFailure = vi.fn();
    await bluetooth.start(onFailure);
    noble.change('poweredOff');
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure.mock.calls[0]?.[0]).toMatchObject({ code: 'adapter_unavailable' });

    await bluetooth.stop();
    noble.change('poweredOn');
    noble.change('poweredOff');
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(noble.stop).not.toHaveBeenCalled();
  });

  it('reads the short uuids the library gives without their leading zeros, as a Coyote 3.0 has', () => {
    expect(fromLibrary('9')).toBe('00000009-0000-1000-8000-00805f9b34fb');
    expect(fromLibrary('180c')).toBe('0000180c-0000-1000-8000-00805f9b34fb');
    expect(fromLibrary('8ec90003f3154f609fb8838830daea50')).toBe('8ec90003-f315-4f60-9fb8-838830daea50');
  });

  it('only discards an instance that found no adapter, whose socket nothing reads', async () => {
    const without = new FakeNoble('unsupported', { isBound: false });
    const found = new FakeNoble('poweredOn');
    const { bluetooth, create } = setUp(without, found);
    await expect(bluetooth.start(() => {})).rejects.toMatchObject({ code: 'adapter_unavailable' });
    expect(without.stop).toHaveBeenCalledTimes(1);

    // An adapter was plugged in since.
    await bluetooth.start(() => {});
    expect(create).toHaveBeenCalledTimes(2);
    expect(found.stop).not.toHaveBeenCalled();
  });
});
