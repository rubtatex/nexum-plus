import {
  TransportError,
  type BluetoothConnection,
  type BluetoothConnectOptions,
  type BluetoothDevice,
} from '@nexumplus/sdk';
import type { BluetoothHardware } from './hardware.ts';

const SEEN_TIMEOUT_MS = 15_000;
/** Seen that recently, a device is still there. */
const RECENT_MS = 5_000;
/** Beyond that, those that are not recent are forgotten. */
const MAX_REMEMBERED = 500;
/** An entry that reconnects should not restart the adapter each time. */
const IDLE_MS = 5_000;

interface Watcher {
  onSeen: (device: BluetoothDevice) => void;
  onFailure: (error: Error) => void;
}

export interface BluetoothHubOptions {
  idleMs?: number;
}

/**
 * Shares the one adapter. Everybody who looks for something uses the same scan, which is paused for the
 * time of each connection because many adapters cannot do both. A device is only connected to once seen,
 * so that one that is absent never holds the adapter. Nothing runs while nobody needs it.
 */
export class BluetoothHub {
  readonly #hardware: BluetoothHardware | undefined;
  readonly #idleMs: number;
  readonly #watchers = new Set<Watcher>();
  /** Devices connected to, or being so. */
  readonly #held = new Set<string>();
  /** When each device was last seen, since the adapter started. */
  readonly #lastSeen = new Map<string, number>();
  #users = 0;
  #idleTimer: NodeJS.Timeout | undefined;
  #isStarted = false;
  #isScanning = false;
  /** What is asked of the adapter, one thing after the other. */
  #turn: Promise<unknown> = Promise.resolve();

  constructor(hardware: BluetoothHardware | undefined, { idleMs = IDLE_MS }: BluetoothHubOptions = {}) {
    this.#hardware = hardware;
    this.#idleMs = idleMs;
  }

  /** Reports what is seen until the returned function is called, or a failure ends it. */
  async watch(onSeen: Watcher['onSeen'], onFailure: Watcher['onFailure']): Promise<() => Promise<void>> {
    const release = this.#use();
    const watcher: Watcher = {
      onSeen,
      onFailure: (error) => {
        release();
        onFailure(error);
      },
    };
    this.#watchers.add(watcher);
    try {
      await this.#inTurn(() => this.#updateScan());
    } catch (error) {
      this.#watchers.delete(watcher);
      release();
      throw error;
    }
    return async () => {
      if (!this.#watchers.delete(watcher)) return;
      await this.#inTurn(() => this.#updateScan()).catch(() => {});
      release();
    };
  }

  async scan(durationMs: number, signal: AbortSignal): Promise<BluetoothDevice[]> {
    const found = new Map<string, BluetoothDevice>();
    await this.#watchUntil(signal, (finish) => {
      const timer = setTimeout(finish, durationMs);
      return { onSeen: (device) => found.set(device.id, device), clean: () => clearTimeout(timer) };
    });
    return [...found.values()];
  }

  async connect(id: string, options: BluetoothConnectOptions, signal: AbortSignal): Promise<BluetoothConnection> {
    if (this.#held.has(id)) throw new TransportError('device_in_use', 'Another entry is connected to this device');
    this.#held.add(id);
    const release = this.#use();
    const forget = () => {
      this.#held.delete(id);
      release();
    };
    try {
      await this.#waitUntilSeen(id, options.timeoutMs ?? SEEN_TIMEOUT_MS, signal);
      const connection = await this.#inTurn(async (hardware) => {
        if (signal.aborted) throw closed();
        await this.#pauseScan(hardware);
        try {
          return await hardware.connect(id);
        } finally {
          // Its failure is not the one of the connection.
          await this.#updateScan().catch((error: unknown) => this.#fail(toError(error)));
        }
      });
      void connection.closed.then(forget);
      if (!signal.aborted) return connection;
      await connection.close();
      throw closed();
    } catch (error) {
      forget();
      throw error;
    }
  }

  /** Stops the adapter without waiting to see whether someone comes back. */
  async close(): Promise<void> {
    clearTimeout(this.#idleTimer);
    this.#watchers.clear();
    this.#turn = this.#turn.then(() => this.#stop()).catch(() => {});
    await this.#turn;
  }

  async #waitUntilSeen(id: string, timeoutMs: number, signal: AbortSignal): Promise<void> {
    if (this.#isRecent(id)) return;
    let isSeen = false;
    await this.#watchUntil(signal, (finish) => {
      const timer = setTimeout(finish, timeoutMs);
      return {
        onSeen: (device) => {
          if (device.id !== id) return;
          isSeen = true;
          finish();
        },
        clean: () => clearTimeout(timer),
      };
    });
    if (!isSeen) throw new TransportError('unreachable', 'The device was not found');
  }

  /** Watches until `finish` is called. Rejects when aborted or when the adapter fails. */
  async #watchUntil(
    signal: AbortSignal,
    begin: (finish: () => void) => { onSeen: Watcher['onSeen']; clean: () => void },
  ): Promise<void> {
    if (signal.aborted) throw closed();
    let end: ((error?: Error) => void) | undefined;
    const ended = new Promise<Error | undefined>((resolve) => (end = resolve));
    const abort = () => end?.(closed());
    signal.addEventListener('abort', abort);
    // The time only counts once the adapter is ready, but it may report devices before `watch` returns.
    let current: ReturnType<typeof begin> | undefined;
    const early: BluetoothDevice[] = [];
    let stop: (() => Promise<void>) | undefined;
    try {
      stop = await this.watch(
        (device) => (current ? current.onSeen(device) : early.push(device)),
        (error) => end?.(error),
      );
      current = begin(() => end?.());
      for (const device of early) current.onSeen(device);
      const error = await ended;
      if (error) throw error;
    } finally {
      current?.clean();
      signal.removeEventListener('abort', abort);
      await stop?.();
    }
  }

  // --- The adapter

  /** Runs `work` once everything asked before is done, with the adapter started. */
  #inTurn<T>(work: (hardware: BluetoothHardware) => Promise<T>): Promise<T> {
    const turn = this.#turn.then(async () => {
      const hardware = this.#hardware;
      if (!hardware) throw new TransportError('adapter_unavailable', 'This server has no access to Bluetooth');
      if (!this.#isStarted) {
        this.#lastSeen.clear();
        await hardware.start((error) => this.#fail(error));
        this.#isStarted = true;
      }
      return work(hardware);
    });
    this.#turn = turn.catch(() => {});
    return turn;
  }

  async #updateScan(): Promise<void> {
    const hardware = this.#hardware!;
    if (this.#watchers.size === 0) {
      await this.#pauseScan(hardware);
    } else if (!this.#isScanning) {
      this.#isScanning = true;
      try {
        await hardware.startScan((device) => {
          this.#remember(device.id);
          for (const { onSeen } of [...this.#watchers]) onSeen(device);
        });
      } catch (error) {
        this.#isScanning = false;
        throw error;
      }
    }
  }

  #isRecent(id: string): boolean {
    const at = this.#isStarted ? this.#lastSeen.get(id) : undefined;
    return at !== undefined && performance.now() - at < RECENT_MS;
  }

  #remember(id: string): void {
    this.#lastSeen.set(id, performance.now());
    if (this.#lastSeen.size <= MAX_REMEMBERED) return;
    for (const known of [...this.#lastSeen.keys()]) if (!this.#isRecent(known)) this.#lastSeen.delete(known);
  }

  async #pauseScan(hardware: BluetoothHardware): Promise<void> {
    if (!this.#isScanning) return;
    this.#isScanning = false;
    await hardware.stopScan();
  }

  /** The adapter is gone. Whoever comes next will try to start it again. */
  #fail(error: Error): void {
    if (this.#isStarted) {
      this.#isStarted = false;
      this.#isScanning = false;
      this.#turn = this.#turn.then(() => this.#hardware?.stop()).catch(() => {});
    }
    const watchers = [...this.#watchers];
    this.#watchers.clear();
    for (const { onFailure } of watchers) onFailure(error);
  }

  /** Keeps the adapter from being stopped until the returned function is called. */
  #use(): () => void {
    this.#users += 1;
    clearTimeout(this.#idleTimer);
    let isHeld = true;
    return () => {
      if (!isHeld) return;
      isHeld = false;
      this.#users -= 1;
      if (this.#users > 0) return;
      this.#idleTimer = setTimeout(() => {
        this.#turn = this.#turn.then(() => (this.#users > 0 ? undefined : this.#stop())).catch(() => {});
      }, this.#idleMs).unref();
    };
  }

  async #stop(): Promise<void> {
    if (!this.#isStarted) return;
    this.#isStarted = false;
    this.#isScanning = false;
    await this.#hardware?.stop();
  }
}

const closed = () => new TransportError('closed', 'No longer needed');

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
