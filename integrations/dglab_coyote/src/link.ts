import { TransportError } from '@nexumplus/sdk';

/** What both generations have in common, whatever the bytes. */
export const CHANNELS = ['a', 'b'] as const;
export type Channel = (typeof CHANNELS)[number];
export type PerChannel<T> = Record<Channel, T>;

/** Every message drives the outputs for that long. */
export const FRAME_MS = 100;
/** Highest strength of a channel. */
export const MAX_STRENGTH = 200;
/** Pulses per second. The device counts in milliseconds between two pulses, from 10 to 1000. */
export const MIN_HZ = 1;
export const MAX_HZ = 100;

export interface Pulse {
  /** How strong it feels at a given strength, from 0 to 100. */
  intensity: number;
  hz: number;
}

/** The next 100 ms of both channels. */
export interface Frame {
  /** Strengths to set. A channel that is absent keeps its own. */
  strengths: Partial<PerChannel<number>>;
  /** One per slice of the frame; undefined for no output at all. */
  pulses: PerChannel<Pulse[] | undefined>;
}

export interface LinkEvents {
  /** `isAnswer` when it answers the last strengths that were sent. */
  onStrength: (strengths: PerChannel<number>, isAnswer: boolean) => void;
  onBattery: (percent: number) => void;
}

/** A Coyote that is connected. */
export interface CoyoteLink {
  /** Into how many equal parts a frame is divided. */
  readonly slicesPerFrame: number;
  /** Listens, and prepares the device. Nothing is output. */
  open(events: LinkEvents): Promise<void>;
  /** Makes the device itself refuse more. Absent when it cannot. */
  setCeilings?(ceilings: PerChannel<number>): Promise<void>;
  /** Resolves once it has left. */
  send(frame: Frame): Promise<void>;
  readBattery(): Promise<number>;
  close(): Promise<void>;
}

/** Milliseconds between two pulses. */
export function toPeriod(hz: number): number {
  return clamp(Math.round(1000 / hz), 10, 1000);
}

/** One byte. */
export function parseBattery(data: Uint8Array): number {
  const [percent] = data;
  if (percent === undefined) throw new TransportError('failed', 'The battery level is empty');
  return clamp(percent, 0, 100);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
