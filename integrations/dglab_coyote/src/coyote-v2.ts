import { TransportError, type BluetoothConnection } from '@nexumplus/sdk';
import {
  CHANNELS,
  clamp,
  MAX_STRENGTH,
  parseBattery,
  toPeriod,
  type Channel,
  type CoyoteLink,
  type Frame,
  type LinkEvents,
  type PerChannel,
  type Pulse,
} from './link.ts';

const uuid = (short: string) => `955a${short}-0fe2-f5aa-a094-84b8d4f3e8ad`;

export const V2 = {
  service: uuid('180b'),
  strength: uuid('1504'),
  pulses: { a: uuid('1506'), b: uuid('1505') },
  config: uuid('1507'),
  batteryService: uuid('180a'),
  battery: uuid('1500'),
} as const;

/** Steps of 10, up to 2000: what the conversion of strengths below relies on. */
export const CONFIG = Uint8Array.of(0x0a, 0xd0, 0x07);
const STEP = 10;

/** Wider pulses, up to 31, are possible but sting. */
const MAX_WIDTH = 20;
const SILENCE = packPulse(1, 9, 0);

/** 11 bits for each channel, the least significant byte first. */
export function encodeStrengths({ a, b }: PerChannel<number>): Uint8Array {
  return toBytes((toStrength(a) << 11) | toStrength(b));
}

export function parseStrengths(data: Uint8Array): PerChannel<number> {
  const [low, middle, high] = data;
  if (low === undefined || middle === undefined || high === undefined) {
    throw new TransportError('failed', 'The strengths are incomplete');
  }
  const bits = low | (middle << 8) | (high << 16);
  return { a: Math.round(((bits >> 11) & 0x7ff) / STEP), b: Math.round((bits & 0x7ff) / STEP) };
}

/** X pulses of 1 ms, then Y ms of rest, each pulse Z times 5 µs wide. */
export function encodePulse(pulse: Pulse | undefined): Uint8Array {
  if (!pulse) return SILENCE;
  const period = toPeriod(pulse.hz);
  const x = Math.max(1, Math.floor(Math.sqrt(period / 1000) * 15));
  return packPulse(x, period - x, Math.round((clamp(pulse.intensity, 0, 100) * MAX_WIDTH) / 100));
}

export class CoyoteV2 implements CoyoteLink {
  readonly slicesPerFrame = 1;
  readonly #connection: BluetoothConnection;
  #events: LinkEvents | undefined;
  /** Both channels are written together: this is what the other one keeps. */
  #strengths: PerChannel<number> = { a: 0, b: 0 };
  /** Channels told to be silent. What they had runs out by itself, so once is enough. */
  readonly #silent = new Set<Channel>();
  #changes = 0;

  constructor(connection: BluetoothConnection) {
    this.#connection = connection;
  }

  async open(events: LinkEvents): Promise<void> {
    this.#events = events;
    await this.#connection.write(V2.service, V2.config, CONFIG);
    await this.#connection.subscribe(V2.service, V2.strength, (data) => this.#note(parseStrengths(data), false));
    await this.#connection.subscribe(V2.batteryService, V2.battery, (data) => events.onBattery(parseBattery(data)));
    this.#strengths = parseStrengths(await this.#connection.read(V2.service, V2.strength));
  }

  async send({ strengths, pulses }: Frame): Promise<void> {
    // They leave one after the other, in this order.
    const writes: Promise<void>[] = [];
    const isChanging = strengths.a !== undefined || strengths.b !== undefined;
    if (isChanging) {
      this.#strengths = { ...this.#strengths, ...strengths };
      writes.push(this.#connection.write(V2.service, V2.strength, encodeStrengths(this.#strengths)));
    }
    for (const channel of CHANNELS) {
      const [pulse] = pulses[channel] ?? [];
      if (!pulse && !isChanging && this.#silent.has(channel)) continue;
      if (pulse) this.#silent.delete(channel);
      else this.#silent.add(channel);
      writes.push(this.#connection.write(V2.service, V2.pulses[channel], encodePulse(pulse)));
    }
    if (isChanging) this.#readBack();
    await Promise.all(writes);
  }

  async readBattery(): Promise<number> {
    return parseBattery(await this.#connection.read(V2.batteryService, V2.battery));
  }

  close(): Promise<void> {
    return this.#connection.close();
  }

  /** Without it, nobody would know: whoever waits then does so in vain. */
  #readBack(): void {
    const change = ++this.#changes;
    this.#connection.read(V2.service, V2.strength).then(
      (data) => this.#note(parseStrengths(data), change === this.#changes),
      () => {},
    );
  }

  #note(strengths: PerChannel<number>, isAnswer: boolean): void {
    this.#strengths = strengths;
    this.#events?.onStrength(strengths, isAnswer);
  }
}

function toStrength(value: number): number {
  return clamp(Math.round(value), 0, MAX_STRENGTH) * STEP;
}

function packPulse(x: number, y: number, z: number): Uint8Array {
  return toBytes((z << 15) | (y << 5) | x);
}

function toBytes(bits: number): Uint8Array {
  return Uint8Array.of(bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff);
}
