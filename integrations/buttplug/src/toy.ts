/** What a toy is, whichever version of the protocol told it. */
export interface Toy {
  /** How messages name it. Only means something to the server, and not for ever. */
  index: number;
  name: string;
  /** The name someone gave it in Intiface. */
  label: string | undefined;
  /** Shortest time between two commands, in milliseconds. 0 when the server does not know. */
  gapMs: number;
  outputs: ToyOutput[];
  sensors: ToySensor[];
}

export interface ToyOutput {
  /** As the protocol calls it: `Vibrate`, `Constrict`… */
  type: string;
  /** How messages name it, among the outputs that take the same message. */
  index: number;
  description: string;
  /** In steps of the toy. Signed when it has a direction. */
  min: number;
  max: number;
  /** Set for what moves to a place over a given time. */
  duration?: { min: number; max: number };
  /** Which message drives it. Only version 3 has several. */
  message: 'OutputCmd' | 'ScalarCmd' | 'RotateCmd' | 'LinearCmd';
}

export interface ToySensor {
  /** `Battery`, `Rssi`, `Pressure`, `Button`… */
  type: string;
  index: number;
  description: string;
  /** One per number in a reading. */
  ranges: { min?: number; max?: number }[];
  /** Whether it answers when asked. Otherwise it only speaks by itself, once subscribed to. */
  isReadable: boolean;
}

export interface Reading {
  toy: number;
  sensor: number;
  type: string;
  values: number[];
}

export type Fields = Record<string, unknown>;
/** A message without its `Id`, which the link adds. */
export type Message = [name: string, fields: Fields];

/** One version of the protocol. */
export interface Dialect {
  hello(clientName: string): Message;
  /** Whether the server agreed to speak this version. */
  isAccepted(serverInfo: Fields): boolean;
  parseList(fields: Fields): Toy[];
  /** Undefined for a message that is not a reading. */
  parseReading(name: string, fields: Fields): Reading | undefined;
  /** `value` is in steps, between `min` and `max` of the output. */
  drive(toy: Toy, output: ToyOutput, value: number, durationMs: number): Message;
  read(toy: Toy, sensor: ToySensor): Message;
  subscribe(toy: Toy, sensor: ToySensor): Message;
  unsubscribe(toy: Toy, sensor: ToySensor): Message;
  stop(toy: Toy): Message;
  stopAll(): Message;
}

// --- Whatever comes from the network is checked before it is used.

export function toFields(value: unknown): Fields {
  return typeof value === 'object' && value !== null ? (value as Fields) : {};
}

export function toList(value: unknown): Fields[] {
  return Array.isArray(value) ? value.map(toFields) : [];
}

export function toText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function toInteger(value: unknown): number | undefined {
  return Number.isSafeInteger(value) ? (value as number) : undefined;
}

export function toRange(value: unknown): { min: number; max: number } | undefined {
  if (!Array.isArray(value)) return undefined;
  const [min, max] = [toInteger(value[0]), toInteger(value[1])];
  return min !== undefined && max !== undefined && min <= max ? { min, max } : undefined;
}

/** What every version says of a toy. Undefined when it could not even be addressed. */
export function parseIdentity(fields: Fields): Omit<Toy, 'outputs' | 'sensors'> | undefined {
  const index = toInteger(fields.DeviceIndex);
  const name = toText(fields.DeviceName);
  if (index === undefined || name === '') return undefined;
  return {
    index,
    name,
    label: toText(fields.DeviceDisplayName) || undefined,
    gapMs: Math.max(0, toInteger(fields.DeviceMessageTimingGap) ?? 0),
  };
}
