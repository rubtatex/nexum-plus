import { setTimeout as pause } from 'node:timers/promises';
import {
  CommandRefusal,
  type AttributeValue,
  type CapabilityValue,
  type Delivery,
  type DeviceHandle,
  type DriverCommand,
  type ReportedValues,
} from '@nexumplus/sdk';
import type { Et312Link } from './link.ts';
import {
  ADDRESS,
  COMMAND,
  COMMAND_MS,
  FLAG,
  MODES,
  POWER_LEVELS,
  POWER_MENU_ITEM,
  POWER_STATUS,
} from './protocol.ts';

const POWER_CHECKS = 5;
const LEVELS = { channel_a: ADDRESS.levelA, channel_b: ADDRESS.levelB } as const;
type Channel = keyof typeof LEVELS;

type Values = Required<ReportedValues>;

/**
 * What the box does, over one connection.
 *
 * Its knobs set the levels until something is asked from here: they are then disabled, which leaves the levels
 * as they are. They are never enabled again, because the levels would jump to wherever the knobs are. Turning the
 * box off and on gives them back.
 */
export class Et312Box {
  readonly #link: Et312Link;
  readonly #handle: Pick<DeviceHandle, 'report' | 'override'>;
  #flags = 0;
  /** As the server knows them: it computes how fast a level may rise from there. */
  #levels: Record<Channel, number> = { channel_a: 0, channel_b: 0 };
  #hasControl = false;
  /** Incremented when both levels are cut: a level asked for before is a step of a rise that is over. */
  #cuts = 0;
  /** Incremented by each stop: what was asked before must not be written after. */
  #stops = 0;
  /** Incremented when something is written: what was being read meanwhile is worth nothing. */
  #changes = 0;
  #last: Promise<unknown> = Promise.resolve();

  constructor(link: Et312Link, handle: Pick<DeviceHandle, 'report' | 'override'>) {
    this.#link = link;
    this.#handle = handle;
  }

  async readFirmware(): Promise<string> {
    const parts: number[] = [];
    for (const offset of [0, 1, 2]) parts.push(await this.#link.read(ADDRESS.firmware + offset));
    return parts.join('.');
  }

  /** Undefined when something was written meanwhile. */
  async read(): Promise<Values | undefined> {
    const changes = this.#changes;
    const flags = await this.#link.read(ADDRESS.flags);
    const levels = await this.#readLevels();
    const multiAdjust = await this.#readMultiAdjust();
    const mode = await this.#link.read(ADDRESS.mode);
    const powerLevel = await this.#link.read(ADDRESS.powerLevel);
    const powerStatus = await this.#link.read(ADDRESS.powerStatus);
    const battery = await this.#link.read(ADDRESS.battery);
    if (changes !== this.#changes) return undefined;
    this.#flags = flags;
    this.#levels = levels;
    this.#hasControl = (flags & FLAG.knobsDisabled) !== 0;
    return {
      capabilities: {
        ...levels,
        multi_adjust: multiAdjust,
        mode: MODES.has(mode) ? String(mode) : null,
        power_level: POWER_LEVELS[powerLevel] ?? null,
      },
      attributes: {
        ...this.#control(),
        battery: powerStatus & POWER_STATUS.hasBattery ? battery : null,
        plugged_in: (powerStatus & POWER_STATUS.isPluggedIn) !== 0,
      },
    };
  }

  async send({ capability, value }: DriverCommand): Promise<Delivery> {
    if (capability === 'channel_a' || capability === 'channel_b') {
      const cuts = this.#cuts;
      await this.#change((write) => this.#setLevel(write, capability, Number(value), cuts));
    } else if (capability === 'multi_adjust') {
      await this.#change((write) => this.#setMultiAdjust(write, Number(value)));
    } else if (capability === 'mode') {
      await this.#change((write) => this.#setMode(write, Number(value)));
    } else {
      await this.#change((write) => this.#setPowerLevel(write, value));
    }
    return 'confirmed';
  }

  /**
   * Both levels in one message, which is enough when the knobs are already disabled. Again once they surely
   * are: until then, they win.
   */
  async stop(): Promise<Delivery> {
    this.#stops += 1;
    this.#changes += 1;
    await this.#link.write(ADDRESS.levelA, [0, 0]);
    await this.#link.write(ADDRESS.flags, [this.#flagsInControl()]);
    await this.#link.write(ADDRESS.levelA, [0, 0]);
    this.#changes += 1;
    this.#hasControl = true;
    this.#handle.report({ attributes: this.#control() });
    return 'confirmed';
  }

  /** One after the other, except for a stop, which goes before what is still waiting. */
  #change(work: (write: Write) => Promise<void>): Promise<void> {
    const stops = this.#stops;
    const write: Write = async (address, values) => {
      if (stops !== this.#stops) throw new Error('Stopped meanwhile');
      this.#changes += 1;
      await this.#link.write(address, values);
      this.#changes += 1;
    };
    const result = this.#last.then(() => work(write));
    this.#last = result.catch(() => {});
    return result;
  }

  async #setLevel(write: Write, channel: Channel, percent: number, cuts: number): Promise<void> {
    if (cuts !== this.#cuts && percent > 0) {
      throw new CommandRefusal('levels_cut', 'The levels went back to 0 meanwhile');
    }
    const believed = this.#levels[channel];
    await this.#takeControl(write);
    const actual = this.#levels[channel];
    // Its knob was lowered unseen: the server would have made this rise a slow one, had it known.
    if (actual < believed && percent > actual) {
      throw new CommandRefusal('knobs_moved', 'The knobs moved meanwhile');
    }
    await write(LEVELS[channel], [toByte(percent)]);
    this.#levels[channel] = percent;
    // What was read before it may have been reported meanwhile.
    this.#handle.report({ capabilities: { [channel]: percent } });
  }

  /** Its range depends on the mode. */
  async #setMultiAdjust(write: Write, percent: number): Promise<void> {
    await this.#takeControl(write);
    const { min, max } = await this.#readMultiAdjustRange();
    await write(ADDRESS.multiAdjust, [Math.round(min + ((max - min) * percent) / 100)]);
  }

  async #setMode(write: Write, mode: number): Promise<void> {
    if (!MODES.has(mode)) throw new Error(`Unknown mode ${mode}`);
    await write(ADDRESS.mode, [mode]);
    await write(ADDRESS.commands, [COMMAND.exitMenu, COMMAND.newMode]);
    await pause(COMMAND_MS);
    if (!this.#hasControl) return;
    this.#flags = await this.#link.read(ADDRESS.flags);
    if (this.#flags & FLAG.knobsDisabled) return;
    // The levels are now those of the knobs, which nobody chose.
    await write(ADDRESS.flags, [this.#flagsInControl()]);
    await this.#cutLevels(write);
  }

  /** The same level is much stronger with more power: both start again from 0. */
  async #setPowerLevel(write: Write, name: CapabilityValue): Promise<void> {
    const index = POWER_LEVELS.findIndex((level) => level === name);
    if (index < 0) throw new Error(`Unknown power level ${String(name)}`);
    await this.#takeControl(write);
    await this.#cutLevels(write);
    await write(ADDRESS.menuItem, [POWER_MENU_ITEM + index]);
    await write(ADDRESS.commands, [COMMAND.setPowerLevel]);
    for (let check = 0; check < POWER_CHECKS; check += 1) {
      await pause(COMMAND_MS);
      if ((await this.#link.read(ADDRESS.powerLevel)) === index) return;
    }
    throw new CommandRefusal('power_unchanged', 'The box did not change its power level');
  }

  async #cutLevels(write: Write): Promise<void> {
    await write(ADDRESS.levelA, [0, 0]);
    this.#levels = { channel_a: 0, channel_b: 0 };
    this.#cuts += 1;
    this.#handle.override(this.#levels);
  }

  async #takeControl(write: Write): Promise<void> {
    if (this.#hasControl) return;
    this.#flags = await this.#link.read(ADDRESS.flags);
    await write(ADDRESS.flags, [this.#flagsInControl()]);
    this.#flags = await this.#link.read(ADDRESS.flags);
    if (!(this.#flags & FLAG.knobsDisabled)) {
      throw new CommandRefusal('knobs_kept', 'The box keeps its knobs');
    }
    this.#hasControl = true;
    // The knobs may have moved since they were read.
    this.#levels = await this.#readLevels();
    this.#handle.report({ capabilities: this.#levels, attributes: this.#control() });
  }

  #flagsInControl(): number {
    return (this.#flags & FLAG.settings) | FLAG.knobsDisabled;
  }

  #control(): Record<string, AttributeValue> {
    return { control: this.#hasControl ? 'server' : 'knobs' };
  }

  async #readLevels(): Promise<Record<Channel, number>> {
    return {
      channel_a: toPercent(await this.#link.read(ADDRESS.levelA)),
      channel_b: toPercent(await this.#link.read(ADDRESS.levelB)),
    };
  }

  async #readMultiAdjust(): Promise<number> {
    const { min, max } = await this.#readMultiAdjustRange();
    if (min === max) return 0;
    const value = await this.#link.read(ADDRESS.multiAdjust);
    return Math.min(Math.max(Math.round(((value - min) / (max - min)) * 100), 0), 100);
  }

  async #readMultiAdjustRange(): Promise<{ min: number; max: number }> {
    return {
      min: await this.#link.read(ADDRESS.multiAdjustMin),
      max: await this.#link.read(ADDRESS.multiAdjustMax),
    };
  }
}

type Write = (address: number, values: readonly number[]) => Promise<void>;

const toByte = (percent: number) => Math.round((percent * 255) / 100);
const toPercent = (byte: number) => Math.round((byte * 100) / 255);
