import {
  TransportError,
  type AttributeValue,
  type Delivery,
  type DeviceDescriptor,
  type DeviceDriver,
  type DeviceHandle,
  type DriverCommand,
} from '@nexumplus/sdk';
import type { ButtplugClient } from './client.ts';
import type { DescribedToy } from './descriptors.ts';
import type { Reading, Toy, ToySensor } from './toy.ts';

const READ_INTERVAL_MS = 1_000;
/** Reading it wakes the radio of the toy, and it hardly changes. */
const BATTERY_INTERVAL_MS = 60_000;

/** What a toy is reached through while it is there. */
interface Presence {
  client: ButtplugClient;
  toy: Toy;
  described: DescribedToy;
}

/** A move under way or over. */
interface Move {
  /** Undefined when nobody knows where it started. */
  from: number | undefined;
  to: number;
  startedAt: number;
  durationMs: number;
}

/** A toy that was seen at least once, there or not. */
export class ToyDevice {
  readonly #handle: DeviceHandle;
  #presence: Presence | undefined;
  /** The last of each output that moves to a place over a time. */
  readonly #moves = new Map<string, Move>();

  constructor(
    presence: Presence,
    addDevice: (descriptor: DeviceDescriptor, driver: DeviceDriver) => DeviceHandle,
  ) {
    this.#handle = addDevice(presence.described.descriptor, {
      send: (command) => this.#send(command),
      stop: () => this.#stop(),
      watch: () => this.#watch(),
    });
    this.appear(presence);
  }

  get toy(): Toy | undefined {
    return this.#presence?.toy;
  }

  /** Also when it was already there, in case it is described otherwise. */
  appear(presence: Presence): void {
    this.#presence = presence;
    this.#handle.describe(presence.described.descriptor);
    this.#handle.setAvailable();
  }

  disappear(): void {
    this.#presence = undefined;
    this.#moves.clear();
    this.#handle.setUnavailable();
  }

  receive({ sensor: index, type, values }: Reading): void {
    const attributes: Record<string, AttributeValue> = {};
    for (const [key, { sensor, position }] of this.#presence?.described.sensors ?? []) {
      const value = values[position];
      if (sensor.index !== index || sensor.type !== type || value === undefined) continue;
      attributes[key] = type === 'Button' ? value !== 0 : value;
    }
    this.#handle.report({ attributes });
  }

  async #send({ capability, value, durationMs = 0 }: DriverCommand): Promise<Delivery> {
    const { client, toy, described } = this.#require();
    const output = described.outputs.get(capability);
    if (!output) throw new TransportError('not_supported', 'The toy no longer has this');
    if (output.duration) this.#noteMove(capability, Number(value), durationMs);
    await client.request(client.dialect.drive(toy, output, Number(value), Math.round(durationMs)));
    // Intiface answers before the toy has it, and may even drop it for a later one.
    return 'sent';
  }

  async #stop(): Promise<Delivery> {
    const { client, toy } = this.#require();
    const isMoving = this.#holdMoves();
    await client.request(client.dialect.stop(toy));
    // Whether a toy gives up a move for another is its own business.
    return isMoving ? 'sent' : 'confirmed';
  }

  /**
   * Intiface leaves moves out when it stops a toy: only another move can replace one, so each is sent where
   * it should be by now. Returns whether there was any.
   */
  #holdMoves(): boolean {
    const { client, toy, described } = this.#require();
    const now = performance.now();
    let isMoving = false;
    for (const [key, move] of this.#moves) {
      const output = described.outputs.get(key);
      if (!output || now >= move.startedAt + move.durationMs) continue;
      isMoving = true;
      const place = placeAt(move, now);
      // Sending it to a guess could be a larger and faster move than the one to end.
      if (place === undefined) continue;
      const value = Math.min(Math.max(Math.round(place), output.min), output.max);
      const capability = described.descriptor.capabilities?.find((one) => one.key === key);
      const durationMs = capability?.kind === 'position' ? capability.duration.min : 0;
      this.#noteMove(key, value, durationMs);
      // The answer to the stop that follows is the one that counts.
      client.request(client.dialect.drive(toy, output, value, durationMs)).catch(() => {});
      this.#handle.override({ [key]: value });
    }
    return isMoving;
  }

  #noteMove(key: string, to: number, durationMs: number): void {
    const last = this.#moves.get(key);
    const startedAt = performance.now();
    this.#moves.set(key, { from: last && placeAt(last, startedAt), to, startedAt, durationMs });
  }

  /** Readings all come through `receive`. */
  #watch(): () => void {
    const presence = this.#presence;
    if (!presence) return () => {};
    const { client, toy, described } = presence;
    const ends = [...new Set([...described.sensors.values()].map(({ sensor }) => sensor))].map((sensor) =>
      sensor.isReadable ? poll(client, toy, sensor) : subscribe(client, toy, sensor),
    );
    return () => ends.forEach((end) => end());
  }

  #require(): Presence {
    if (!this.#presence) throw new TransportError('closed', 'The toy is not connected to Intiface');
    return this.#presence;
  }
}

/** Undefined while nobody can tell. */
function placeAt({ from, to, startedAt, durationMs }: Move, now: number): number | undefined {
  if (now >= startedAt + durationMs) return to;
  return from === undefined ? undefined : from + ((to - from) * (now - startedAt)) / durationMs;
}

function poll(client: ButtplugClient, toy: Toy, sensor: ToySensor): () => void {
  let timer: NodeJS.Timeout | undefined;
  let isOver = false;
  const readOnce = async () => {
    // A toy that does not answer this time may answer the next.
    await client.request(client.dialect.read(toy, sensor)).catch(() => {});
    if (!isOver) timer = setTimeout(() => void readOnce(), sensor.type === 'Battery' ? BATTERY_INTERVAL_MS : READ_INTERVAL_MS);
  };
  void readOnce();
  return () => {
    isOver = true;
    clearTimeout(timer);
  };
}

function subscribe(client: ButtplugClient, toy: Toy, sensor: ToySensor): () => void {
  client.request(client.dialect.subscribe(toy, sensor)).catch(() => {});
  return () => {
    client.request(client.dialect.unsubscribe(toy, sensor)).catch(() => {});
  };
}
