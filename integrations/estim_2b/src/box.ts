import {
  TransportError,
  type CapabilityValue,
  type Delivery,
  type DeviceHandle,
  type DriverCommand,
  type SerialConnection,
} from '@nexumplus/sdk';
import type { BoxLink } from './box-link.ts';
import { toCapabilities, toCommand } from './descriptor.ts';
import { LOW_POWER, READ_STATUS, type Status } from './protocol.ts';

/** While someone looks, counted from the last answer. */
const WATCHED_POLL_MS = 175;
/** Otherwise: enough to notice a knob that was turned, or a box that was switched off. */
const IDLE_POLL_MS = 2_000;
const MAX_FAILURES = 3;

/** Drives the box, and keeps the server aware of what is changed on the box itself. */
export class Box {
  /** Set once the device is declared. */
  handle!: DeviceHandle;
  #link: BoxLink | undefined;
  #connection: SerialConnection | undefined;
  /** What the server believes. Telling it again what it knows would slow down a rise under way. */
  readonly #told = new Map<string, CapabilityValue>();
  #isWatched = false;
  #failures = 0;
  #timer: NodeJS.Timeout | undefined;

  /** `status` was just read: nothing is sent to a box that comes back. */
  connect(connection: SerialConnection, link: BoxLink, status: Status): void {
    this.#connection = connection;
    this.#link = link;
    this.#failures = 0;
    this.#told.clear();
    const capabilities = toCapabilities(status);
    for (const [key, value] of Object.entries(capabilities)) this.#told.set(key, value);
    this.handle.setInfo({ firmware: status.firmware });
    this.handle.setAvailable({ attributes: toAttributes(status), capabilities });
    this.#planPoll();
  }

  disconnect(): void {
    clearTimeout(this.#timer);
    this.#link = undefined;
    this.#connection = undefined;
    this.handle.setUnavailable();
  }

  async send({ capability, value }: DriverCommand): Promise<Delivery> {
    const exchange = this.#run((link) => link.exchange(toCommand(capability, value)));
    // Both channels go to 0: a rise meant for one range must not go on in the other. What is asked from here
    // on leaves after this command.
    if (capability === 'power') this.#forgetLevels();
    const status = await exchange;
    this.#told.set(capability, value);
    this.#tell(status, capability);
    const actual = toCapabilities(status)[capability];
    return actual === value ? 'confirmed' : 'sent';
  }

  /** One command does it all. The answer tells whether it did; otherwise each channel is told. */
  async stop(): Promise<Delivery> {
    let error: unknown;
    for (const line of [LOW_POWER, 'A0', 'B0', READ_STATUS]) {
      try {
        const status = await this.#run((link) => link.exchangeNow(line));
        this.#tell(status);
        if (status.a === 0 && status.b === 0 && status.power === 'low') return 'confirmed';
      } catch (reason) {
        error = reason;
      }
    }
    throw error instanceof Error ? error : new Error('The box did not go to zero');
  }

  watch(): () => void {
    this.#isWatched = true;
    this.#planPoll();
    return () => {
      this.#isWatched = false;
      this.#planPoll();
    };
  }

  /** Should the box not follow, its next status says what it still has. */
  #forgetLevels(): void {
    const levels = { channel_a: 0, channel_b: 0 };
    for (const [key, value] of Object.entries(levels)) this.#told.set(key, value);
    this.handle.override(levels);
  }

  async #run(exchange: (link: BoxLink) => Promise<Status>): Promise<Status> {
    const link = this.#link;
    if (!link) throw new TransportError('closed', 'The box is not connected');
    try {
      const status = await exchange(link);
      this.#failures = 0;
      return status;
    } catch (error) {
      if (error instanceof TransportError && link === this.#link) {
        this.#failures += 1;
        // The port is there but the box no longer answers: start again from the beginning.
        if (this.#failures >= MAX_FAILURES) void this.#connection?.close();
      }
      throw error;
    } finally {
      if (link === this.#link) this.#planPoll();
    }
  }

  /** Every answer is a status, so nothing is asked while commands go through. */
  #planPoll(): void {
    clearTimeout(this.#timer);
    if (!this.#link) return;
    const isUrgent = this.#isWatched || this.#failures > 0;
    this.#timer = setTimeout(() => {
      this.#run((link) => link.exchange(READ_STATUS)).then(
        (status) => this.#tell(status),
        () => {},
      );
    }, isUrgent ? WATCHED_POLL_MS : IDLE_POLL_MS);
  }

  /** Reports what differs from what the server believes, except `sending`, which it learns by the delivery. */
  #tell(status: Status, sending?: string): void {
    const changes: Record<string, CapabilityValue> = {};
    for (const [key, value] of Object.entries(toCapabilities(status))) {
      if (key === sending || this.#told.get(key) === value) continue;
      this.#told.set(key, value);
      changes[key] = value;
    }
    this.handle.report({ attributes: toAttributes(status), capabilities: changes });
  }
}

function toAttributes({ battery, joined }: Status) {
  return { battery, joined };
}
