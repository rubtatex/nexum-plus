import {
  CommandRefusal,
  type AttributeValue,
  type CapabilityValue,
  type Delivery,
  type DriverCommand,
  type PatternFrame,
  type ReportedValues,
} from '@nexumplus/sdk';
import { channelKeys } from './descriptors.ts';
import type { VirtualEntry } from './entry.ts';

const LATENCY_MS = 15;
const MEASURE_MS = 1_000;

/** Stands for the hardware: it keeps its own values, and answers late or not at all. */
export class VirtualBox {
  acknowledges = true;
  /** Everything but a stop. */
  refuses = false;
  readonly #values = new Map<string, CapabilityValue>();
  readonly #channels: string[];
  #isReachable = true;
  #battery = 87;

  constructor({ channels, lock }: VirtualEntry) {
    this.#channels = channelKeys(channels);
    for (const key of this.#channels) this.#values.set(key, 0);
    for (const [key, value] of Object.entries({
      mode: 'continuous',
      frequency: 50,
      rotation: 0,
      stroke: 0,
      light: false,
      message: '',
      ...(lock && { lock: false }),
    })) {
      this.#values.set(key, value);
    }
  }

  async receive({ capability, value }: DriverCommand): Promise<Delivery> {
    await this.#travel();
    this.#requireConsent();
    if (this.#values.has(capability)) this.#values.set(capability, value);
    return this.acknowledges ? 'confirmed' : 'sent';
  }

  /** A real one would send the four pulses together. Nothing is left to drop when a command follows. */
  async play({ capability, points }: PatternFrame): Promise<Delivery> {
    await this.#travel();
    this.#requireConsent();
    for (const { value } of points) this.#values.set(capability, value);
    return this.acknowledges ? 'confirmed' : 'sent';
  }

  async stop(keep: readonly string[]): Promise<Delivery> {
    await this.#travel();
    this.#cutOutputs();
    if (this.#values.has('lock') && !keep.includes('lock')) this.#values.set('lock', false);
    return this.acknowledges ? 'confirmed' : 'sent';
  }

  setReachable(isReachable: boolean): void {
    this.#isReachable = isReachable;
    // Like the real ones: the outputs stop by themselves without a link, the lock stays as it is.
    if (!isReachable) this.#cutOutputs();
  }

  read(): ReportedValues {
    return { capabilities: Object.fromEntries(this.#values), attributes: this.#measureOnce() };
  }

  /** Someone turns the knob of the first channel, on the box itself. */
  turnKnob(): Record<string, CapabilityValue> {
    if (!this.#isReachable) throw new Error('The virtual box is off');
    const [key = 'channel_a'] = this.#channels;
    const value = (Number(this.#values.get(key)) + 5) % 50;
    this.#values.set(key, value);
    return { [key]: value };
  }

  changeBattery(): ReportedValues['attributes'] {
    this.#battery = 100;
    return this.#measureOnce();
  }

  measure(report: (attributes: Record<string, AttributeValue>) => void): () => void {
    const measureOnce = () => {
      if (this.#isReachable) report(this.#measureOnce());
    };
    measureOnce();
    const timer = setInterval(measureOnce, MEASURE_MS);
    return () => clearInterval(timer);
  }

  #measureOnce(): Record<string, AttributeValue> {
    const isRunning = [...this.#channels, 'rotation'].some((key) => this.#values.get(key) !== 0);
    this.#battery = Math.max(5, this.#battery - (isRunning ? 0.1 : 0.01));
    return {
      battery: Math.round(this.#battery),
      temperature: Math.round((31 + Math.sin(Date.now() / 10_000) * 2) * 10) / 10,
      charging: false,
      activity: isRunning ? 'running' : 'idle',
    };
  }

  #cutOutputs(): void {
    for (const key of [...this.#channels, 'rotation']) this.#values.set(key, 0);
  }

  #requireConsent(): void {
    if (this.refuses) throw new CommandRefusal('told_to_refuse', 'The virtual box refuses every command');
  }

  async #travel(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, LATENCY_MS));
    if (!this.#isReachable) throw new Error('The virtual box does not answer');
  }
}
