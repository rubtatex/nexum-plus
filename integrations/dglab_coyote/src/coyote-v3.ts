import type { BluetoothConnection } from '@nexumplus/sdk';
import {
  clamp,
  MAX_STRENGTH,
  parseBattery,
  toPeriod,
  type CoyoteLink,
  type Frame,
  type LinkEvents,
  type PerChannel,
  type Pulse,
} from './link.ts';
import { BALANCE } from './unverified.ts';

export const V3 = {
  service: '180c',
  write: '150a',
  notify: '150b',
  batteryService: '180a',
  battery: '1500',
} as const;

const SLICES = 4;
/** An intensity above 100 makes the device drop the whole channel: the documented way to say "no output". */
const NO_OUTPUT = [0, 0, 0, 0, 0, 0, 0, 101];

/** How a strength is meant. The numbers are those of the protocol. */
const MODES = { keep: 0b00, raise: 0b01, lower: 0b10, set: 0b11 } as const;
export interface StrengthChange {
  mode: keyof typeof MODES;
  value: number;
}
const KEEP: StrengthChange = { mode: 'keep', value: 0 };

/** From milliseconds between two pulses, 10 to 1000, to the 10 to 240 that is sent. */
export function encodePeriod(periodMs: number): number {
  const period = clamp(Math.floor(periodMs), 10, 1000);
  if (period <= 100) return period;
  if (period <= 600) return Math.floor((period - 100) / 5) + 100;
  return Math.floor((period - 600) / 10) + 200;
}

/** `B0`: strengths and pulses of both channels. An answer is asked for when `sequence` is not 0. */
export function encodeFrame(
  sequence: number,
  changes: Partial<PerChannel<StrengthChange>>,
  pulses: Frame['pulses'],
): Uint8Array {
  const { a = KEEP, b = KEEP } = changes;
  return Uint8Array.from([
    0xb0,
    (sequence << 4) | (MODES[a.mode] << 2) | MODES[b.mode],
    toStrength(a.value),
    toStrength(b.value),
    ...encodePulses(pulses.a),
    ...encodePulses(pulses.b),
  ]);
}

/** `BF`: the strengths the device refuses to exceed, even from its own wheels. It keeps them when turned off. */
export function encodeCeilings({ a, b }: PerChannel<number>): Uint8Array {
  const { frequency, intensity } = BALANCE;
  return Uint8Array.from([0xbf, toStrength(a), toStrength(b), frequency, frequency, intensity, intensity]);
}

/** `B1`: the strengths the device has. Undefined for any other message. */
export function parseStrengths(data: Uint8Array): { sequence: number; strengths: PerChannel<number> } | undefined {
  const [header, sequence, a, b] = data;
  if (header !== 0xb1 || sequence === undefined || a === undefined || b === undefined) return undefined;
  return { sequence, strengths: { a, b } };
}

export class CoyoteV3 implements CoyoteLink {
  readonly slicesPerFrame = SLICES;
  readonly #connection: BluetoothConnection;
  readonly #canSkipResponse: boolean;
  #sequence = 0;
  #events: LinkEvents | undefined;

  constructor(connection: BluetoothConnection) {
    this.#connection = connection;
    this.#canSkipResponse = connection.characteristics.some(
      ({ uuid, canWriteWithoutResponse }) => canWriteWithoutResponse && uuid.startsWith(`0000${V3.write}`),
    );
  }

  async open(events: LinkEvents): Promise<void> {
    this.#events = events;
    await this.#connection.subscribe(V3.service, V3.notify, (data) => {
      const message = parseStrengths(data);
      if (!message) return;
      const isAnswer = message.sequence !== 0 && message.sequence === this.#sequence;
      this.#events?.onStrength(message.strengths, isAnswer);
    });
    await this.#connection.subscribe(V3.batteryService, V3.battery, (data) => events.onBattery(parseBattery(data)));
  }

  async setCeilings(ceilings: PerChannel<number>): Promise<void> {
    await this.#connection.write(V3.service, V3.write, encodeCeilings(ceilings));
  }

  async send({ strengths, pulses }: Frame): Promise<void> {
    const { a, b } = strengths;
    if (a === undefined && b === undefined) {
      // The next one comes too soon for a lost one to matter.
      const options = this.#canSkipResponse ? { withoutResponse: true } : {};
      await this.#connection.write(V3.service, V3.write, encodeFrame(0, {}, pulses), options);
      return;
    }
    this.#sequence = (this.#sequence % 15) + 1;
    const changes: Partial<PerChannel<StrengthChange>> = {
      ...(a !== undefined && { a: { mode: 'set', value: a } }),
      ...(b !== undefined && { b: { mode: 'set', value: b } }),
    };
    await this.#connection.write(V3.service, V3.write, encodeFrame(this.#sequence, changes, pulses));
  }

  async readBattery(): Promise<number> {
    return parseBattery(await this.#connection.read(V3.batteryService, V3.battery));
  }

  close(): Promise<void> {
    return this.#connection.close();
  }
}

/** The device takes anything above the highest as 0. */
function toStrength(value: number): number {
  return clamp(Math.round(value), 0, MAX_STRENGTH);
}

function encodePulses(pulses: Pulse[] | undefined): number[] {
  if (!pulses) return NO_OUTPUT;
  if (pulses.length !== SLICES) throw new RangeError(`A frame has ${SLICES} slices`);
  return [
    ...pulses.map(({ hz }) => encodePeriod(toPeriod(hz))),
    ...pulses.map(({ intensity }) => clamp(Math.round(intensity), 0, 100)),
  ];
}
