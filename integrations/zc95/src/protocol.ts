import type { JsonObject, SerialSettings } from '@nexumplus/sdk';

export const SETTINGS: SerialSettings = { baudRate: 115_200 };
export const CHANNELS = [1, 2, 3, 4] as const;

const STX = 0x02;
const ETX = 0x03;
/** Alone, outside any message: ends the running pattern and forgets the levels. */
export const RESET = Uint8Array.of(0x04);

/** Far above any list of patterns. */
const MAX_FRAME_LENGTH = 65_536;

export interface Message {
  Type: string;
  /** That of the request it answers, -1 when the box speaks by itself. */
  MsgId: number;
  [field: string]: unknown;
}

export function encode(message: JsonObject): Uint8Array {
  return Buffer.concat([Uint8Array.of(STX), Buffer.from(JSON.stringify(message), 'utf8'), Uint8Array.of(ETX)]);
}

/** Finds the messages in what is received. Anything outside STX and ETX, or that is not a message, is ignored. */
export class Decoder {
  readonly #onMessage: (message: Message) => void;
  #bytes: number[] | undefined;

  constructor(onMessage: (message: Message) => void) {
    this.#onMessage = onMessage;
  }

  push(data: Uint8Array): void {
    for (const byte of data) {
      if (byte === STX) {
        this.#bytes = [];
      } else if (byte === ETX) {
        const message = this.#bytes && parse(Buffer.from(this.#bytes).toString('utf8'));
        this.#bytes = undefined;
        if (message) this.#onMessage(message);
      } else if (this.#bytes) {
        this.#bytes.push(byte);
        if (this.#bytes.length > MAX_FRAME_LENGTH) this.#bytes = undefined;
      }
    }
  }
}

function parse(text: string): Message | undefined {
  try {
    const message: unknown = JSON.parse(text);
    return isRecord(message) && typeof message.Type === 'string' && typeof message.MsgId === 'number'
      ? (message as Message)
      : undefined;
  } catch {
    return undefined;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Power goes from 0 to 1000 on the wire, and in percent for people. */
export function toWire(percent: number): number {
  return Math.round(percent * 10);
}

/** Rounded down, so that sending it back never raises anything. */
export function fromWire(power: number): number {
  return Math.floor(power / 10);
}

export interface ChannelPower {
  channel: number;
  /** Percent, all three. What comes out at this moment. */
  output: number;
  /** The level set, or the dial when it is lower. */
  level: number;
  /** The dial on the box. */
  dial: number;
}

/** The channels 1 to 4 of a `PowerStatus`. A channel described badly is left out. */
export function parsePowerStatus({ Channels: channels }: Message): ChannelPower[] {
  if (!Array.isArray(channels)) return [];
  return (channels as unknown[]).flatMap((item) => {
    if (!isRecord(item)) return [];
    const { Channel: channel, OutputPower: output, MaxOutputPower: level, PowerLimit: dial } = item;
    const isKnown = CHANNELS.some((number) => number === channel);
    if (!isKnown || !isPower(output) || !isPower(level) || !isPower(dial)) return [];
    return [{ channel: Number(channel), output: fromWire(output), level: fromWire(level), dial: fromWire(dial) }];
  });
}

function isPower(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 1_000;
}
