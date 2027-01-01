import type { EntryAudio } from './audio.ts';
import type { DeviceDescriptor, DeviceDriver, DeviceHandle } from './device.ts';
import type { ConfigFlow, FlowContext } from './flow.ts';
import type { JsonObject } from './json.ts';
import type { Transports } from './transports.ts';

type LogMethod = {
  (message: string): void;
  (details: object, message: string): void;
};

export interface Logger {
  debug: LogMethod;
  info: LogMethod;
  warn: LogMethod;
  error: LogMethod;
}

/** Whatever a transport still holds is closed after the teardown. */
export interface EntryContext<Data> extends Transports {
  readonly id: string;
  readonly title: string;
  readonly data: Data;
  readonly log: Logger;
  /** Aborted when the entry is torn down: disabled, reloaded, removed, or the server stops. */
  readonly signal: AbortSignal;
  /**
   * Declares a device of this entry, unavailable until the handle says otherwise. Declaring a key
   * already known brings the same device back. Throws when the description is not acceptable.
   */
  addDevice: (descriptor: DeviceDescriptor, driver: DeviceDriver) => DeviceHandle;
  /** Since 1.1: absent on an earlier server. */
  readonly audio?: EntryAudio;
  /** Replaces the stored data, for example after a key was renewed. */
  saveData: (data: JsonObject) => void;
}

/**
 * Releases what the setup opened. Devices were already brought to their safe values, and the links given by
 * the transports still work.
 */
export type Teardown = () => void | Promise<void>;

/** What the code of an integration exports by default. */
export interface Integration<Data = unknown> {
  createFlow(context: FlowContext): ConfigFlow;
  /** Checks stored data, possibly written by an older version. Throws when it cannot be used. */
  parseEntry(data: JsonObject): Data;
  /**
   * Starts an entry. Return soon: declare the devices and connect in the background, with
   * `keepConnected` for example. An unreachable device is not a failure.
   */
  setup(entry: EntryContext<Data>): void | Teardown | Promise<void | Teardown>;
}

/** Gives the types of an integration while keeping `Data` inferred. */
export function defineIntegration<Data>(integration: Integration<Data>): Integration<Data> {
  return integration;
}
