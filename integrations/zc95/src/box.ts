import {
  CommandRefusal,
  TransportError,
  type AttributeValue,
  type CapabilityValue,
  type Delivery,
  type DeviceHandle,
  type DriverCommand,
  type JsonObject,
  type Logger,
  type SerialConnection,
} from '@nexumplus/sdk';
import { isTimeout, Refusal, type BoxLink } from './box-link.ts';
import { channelKey, OFF, toValue, type BoxDescription, type Control } from './descriptor.ts';
import type { Pattern } from './patterns.ts';
import { CHANNELS, parsePowerStatus, toWire, type ChannelPower, type Message } from './protocol.ts';

/** Timeouts in a row after which the box is considered gone. */
const MAX_FAILURES = 2;
/** What the box says of a level sooner than that after a command may be older than the command. */
const SETTLE_MS = 300;

/** Drives the box: which pattern runs, its settings, and the level of each channel. */
export class Box {
  /** Set once the device is declared. */
  handle!: DeviceHandle;
  readonly #log: Logger;
  #description: BoxDescription;
  #link: BoxLink | undefined;
  #connection: SerialConnection | undefined;
  #running: Pattern | undefined;
  #isStarting = false;
  /** Percent, by channel from 1. What the box was told. */
  #levels = [0, 0, 0, 0];
  /** Percent. Undefined until the box says them. */
  #dials: (number | undefined)[] = [];
  #changedAt = -Infinity;
  /** A command got no answer: nobody knows which levels the box has. */
  #isDoubtful = false;
  #settling: NodeJS.Timeout | undefined;
  #failures = 0;

  constructor(log: Logger, description: BoxDescription) {
    this.#log = log;
    this.#description = description;
  }

  /** The box was just reset: nothing runs. */
  connect(connection: SerialConnection, link: BoxLink, description: BoxDescription): void {
    this.#connection = connection;
    this.#link = link;
    this.#description = description;
    this.#failures = 0;
    this.#noteStopped();
    this.handle.setAvailable(this.#readStopped());
  }

  disconnect(): void {
    clearTimeout(this.#settling);
    this.#link = undefined;
    this.#connection = undefined;
    this.#running = undefined;
    this.handle.setUnavailable();
  }

  async send({ capability, value, durationMs }: DriverCommand): Promise<Delivery> {
    if (capability === 'pattern') {
      await (value === OFF ? this.stop() : this.#start(String(value)));
      return 'confirmed';
    }
    const channel = CHANNELS.find((number) => channelKey(number) === capability);
    if (channel) return this.#setLevel(channel, Number(value));
    const control = this.#description.controls.get(capability);
    if (!control) throw new Error(`Nothing to send for "${capability}"`);
    return this.#setControl(control, value, durationMs);
  }

  async stop(): Promise<Delivery> {
    await this.#stop();
    this.handle.report({ capabilities: { pattern: OFF } });
    return 'confirmed';
  }

  /** The reset needs one byte and no turn. Without its proof, the ordinary way is tried too. */
  async #stop(): Promise<void> {
    const link = this.#requireLink();
    clearTimeout(this.#settling);
    // Commands are refused from here on.
    this.#running = undefined;
    try {
      await this.#watchLink(link.reset());
    } catch (error) {
      if (!(error instanceof Refusal) && !isTimeout(error)) throw error;
      await this.#watchLink(link.ask('PatternStop', 'Ack'));
    }
    this.#noteStopped();
    const { capabilities, attributes } = this.#readStopped();
    // Another pattern may be about to start: whoever wants this one off says so.
    this.handle.override(Object.fromEntries(Object.entries(capabilities).filter(([key]) => key !== 'pattern')));
    this.handle.report({ attributes });
  }

  /** What the box says by itself. */
  receive(message: Message): void {
    // The first status may come before the end of the start, and the next one only when something changes.
    if (!this.#running && !this.#isStarting) return;
    switch (message.Type) {
      case 'PowerStatus':
        this.#takePower(parsePowerStatus(message));
        break;
      case 'MenuOptionChanged': {
        const { MenuId: id, Value: value } = message;
        if (typeof value === 'number') this.#reportItem(Number(id), value);
        break;
      }
      case 'LuaScriptError':
        this.#log.warn('the script of the pattern failed');
        this.stop().catch((error: unknown) => this.#log.warn({ err: error }, 'could not stop the failed pattern'));
        break;
    }
  }

  /** Any other pattern is stopped first, and every channel begins at zero, whatever was being raised. */
  async #start(name: string): Promise<void> {
    const pattern = this.#description.patterns.get(name);
    if (!pattern) throw new Error(`No pattern "${name}"`);
    if (this.#running === pattern) return;
    if (this.#running) await this.#stop();
    const link = this.#requireLink();
    const { session } = link;
    this.#isStarting = true;
    this.#changedAt = performance.now();
    try {
      await this.#watchLink(link.ask('PatternStart', 'Ack', { Index: pattern.id }, { session }));
      // The reset forgot the levels. This does not depend on it.
      await this.#watchLink(link.ask('SetPower', 'Ack', toPower([0, 0, 0, 0]), { session }));
    } catch (error) {
      // It may run: nobody would know. A stop meanwhile has already seen to it.
      if (link === this.#link && link.session === session) await this.stop().catch(() => {});
      throw error;
    } finally {
      this.#isStarting = false;
    }
    if (link !== this.#link || link.session !== session) {
      throw new CommandRefusal('stopped', 'The box was stopped meanwhile');
    }
    this.#levels = [0, 0, 0, 0];
    this.handle.override(Object.fromEntries(CHANNELS.map((channel) => [channelKey(channel), 0])));
    this.#running = pattern;
    for (const item of pattern.items) this.#reportItem(item.id, item.default);
    this.#settleLater();
  }

  async #setLevel(channel: number, percent: number): Promise<Delivery> {
    if (!this.#running) {
      if (percent === 0) return 'confirmed';
      throw new CommandRefusal('nothing_runs', 'No pattern is running');
    }
    this.#changedAt = performance.now();
    const index = channel - 1;
    const previous = this.#levels[index]!;
    // The box does the same, but would then rise by itself when its dial is turned up.
    const level = Math.min(percent, this.#dials[index] ?? percent);
    this.#levels[index] = level;
    try {
      await this.#sendLevels();
    } catch (error) {
      // Otherwise it would leave with the next command for another channel.
      if (this.#levels[index] === level) this.#levels[index] = Math.min(previous, level);
      this.#isDoubtful = true;
      throw error;
    }
    return 'confirmed';
  }

  /** One message carries the four channels, as they are when it leaves. */
  async #sendLevels(): Promise<void> {
    const link = this.#requireLink();
    try {
      await this.#watchLink(link.ask('SetPower', 'Ack', () => toPower(this.#levels)));
    } finally {
      this.#settleLater();
    }
  }

  async #setControl(control: Control, value: CapabilityValue, durationMs = 200): Promise<Delivery> {
    const link = this.#requireLink();
    const { session } = link;
    if (this.#running !== control.pattern) {
      throw new CommandRefusal('pattern_not_running', `The pattern "${control.pattern.name}" is not running`);
    }
    const ask = (type: string, fields: JsonObject) => this.#watchLink(link.ask(type, 'Ack', fields, { session }));
    if ('button' in control) {
      try {
        await ask('PatternSoftButton', { Pressed: 1 });
        await new Promise((resolve) => setTimeout(resolve, durationMs));
      } finally {
        // Also when nobody knows whether it was pressed. A stop has already ended everything.
        if (link.session === session) await ask('PatternSoftButton', { Pressed: 0 });
      }
    } else if (control.item.type === 'choice') {
      await ask('PatternMultiChoiceChange', { MenuId: control.item.id, ChoiceId: Number(value) });
    } else {
      await ask('PatternMinMaxChange', { MenuId: control.item.id, NewValue: Number(value) });
    }
    return 'confirmed';
  }

  #takePower(channels: ChannelPower[]): void {
    const attributes: Record<string, AttributeValue> = {};
    const isSettled = performance.now() - this.#changedAt > SETTLE_MS;
    let isTold = false;
    for (const { channel, output, level, dial } of channels) {
      const index = channel - 1;
      this.#dials[index] = dial;
      attributes[`dial_${channel}`] = dial;
      attributes[`output_${channel}`] = output;
      if (this.#levels[index]! > dial) isTold = true;
      // What the box really has, whatever it was told.
      else if (isSettled && this.#levels[index] !== level) {
        this.#levels[index] = level;
        this.handle.report({ capabilities: { [channelKey(channel)]: level } });
      }
    }
    this.handle.report({ attributes });
    if (isTold && isSettled) this.#settleLater();
  }

  /** Once nothing changes any more. A rise under way must not be disturbed at each of its steps. */
  #settleLater(): void {
    this.#changedAt = performance.now();
    clearTimeout(this.#settling);
    if (!this.#running) return;
    this.#settling = setTimeout(() => this.#settle(), SETTLE_MS);
  }

  /** Tells the box to stay at its dials, so that turning one up raises nothing, and the server where it is. */
  #settle(): void {
    if (!this.#running) return;
    const lowered = this.#levels.map((level, index) => Math.min(level, this.#dials[index] ?? level));
    const isLowered = lowered.some((level, index) => level !== this.#levels[index]);
    this.#levels = lowered;
    this.handle.report({
      capabilities: Object.fromEntries(CHANNELS.map((channel) => [channelKey(channel), lowered[channel - 1]!])),
    });
    if (!isLowered && !this.#isDoubtful) return;
    this.#isDoubtful = false;
    this.#sendLevels().catch((error: unknown) => this.#log.warn({ err: error }, 'level not lowered'));
  }

  #reportItem(id: number, value: number): void {
    for (const [key, control] of this.#description.controls) {
      if (control.pattern !== this.#running || !('item' in control) || control.item.id !== id) continue;
      this.handle.report({ capabilities: { [key]: toValue(control.item, value) } });
    }
  }

  #noteStopped(): void {
    clearTimeout(this.#settling);
    this.#running = undefined;
    this.#levels = [0, 0, 0, 0];
    this.#dials = [];
    this.#changedAt = -Infinity;
    this.#isDoubtful = false;
  }

  #readStopped() {
    const capabilities: Record<string, CapabilityValue> = { pattern: OFF };
    const attributes: Record<string, AttributeValue> = {};
    for (const key of this.#description.controls.keys()) capabilities[key] = null;
    for (const channel of CHANNELS) {
      capabilities[channelKey(channel)] = 0;
      attributes[`output_${channel}`] = 0;
      // Only said while a pattern runs.
      attributes[`dial_${channel}`] = null;
    }
    return { attributes, capabilities };
  }

  #requireLink(): BoxLink {
    if (!this.#link) throw new TransportError('closed', 'The box is not connected');
    return this.#link;
  }

  /** Nothing is asked of a box at rest: only commands tell that it no longer answers. */
  async #watchLink<T>(reply: Promise<T>): Promise<T> {
    try {
      const result = await reply;
      this.#failures = 0;
      return result;
    } catch (error) {
      if (isTimeout(error)) {
        this.#failures += 1;
        // Starting again begins with a reset, for a box that would still be running.
        if (this.#failures >= MAX_FAILURES) void this.#connection?.close();
      }
      throw error;
    }
  }
}

function toPower(levels: readonly number[]): JsonObject {
  return Object.fromEntries(levels.map((level, index) => [`Chan${index + 1}`, toWire(level)]));
}
