import type { SerialSettings } from '@nexumplus/sdk';

/**
 * What is said to the box, and where things are in its memory. Written from the description of the protocol by
 * the Buttshock project, for the firmwares 1.5 and 1.6:
 * https://buttplug.io/stpihkal/protocols/erostek/erostek-et312b
 *
 * NOT CERTAIN, to be tried on a box before relying on it:
 * - nothing describes what the box does when the host goes away. It has no known watchdog and its memory stays
 *   as it was, hence `linkLoss: 'keeps'`;
 * - that a knob is left where it was read last when the knobs are disabled, so that taking control changes nothing;
 * - that a new mode leaves the knobs disabled: this is read again after each one;
 * - that setting the power level works outside its menu: the result is read, and anything else is a failure;
 * - that 0 in a level means no output at all;
 * - what the box answers to a wrong checksum: anything unexpected counts as no answer.
 */
export const SETTINGS: SerialSettings = { baudRate: 19_200 };

export const ADDRESS = {
  model: 0x00fc,
  /** Three bytes: major, minor, internal. */
  firmware: 0x00fd,
  flags: 0x400f,
  /** The level of the channel B follows: both can be written at once. */
  levelA: 0x4064,
  levelB: 0x4065,
  /** Up to two commands, executed one after the other. */
  commands: 0x4070,
  menuItem: 0x4078,
  mode: 0x407b,
  multiAdjustMin: 0x4086,
  multiAdjustMax: 0x4087,
  powerLevel: 0x41f4,
  /** From 0 to 99. */
  battery: 0x4203,
  multiAdjust: 0x420d,
  key: 0x4213,
  powerStatus: 0x4215,
} as const;

export const MODEL_ET312 = 0x0c;

export const FLAG = {
  knobsDisabled: 0x01,
  /** Those a host may write back. The bit 1 makes the box jump to another module: never repeat it. */
  settings: 0x0c,
} as const;

export const POWER_STATUS = { hasBattery: 0x01, isPluggedIn: 0x02 } as const;

export const COMMAND = { exitMenu: 0x04, setPowerLevel: 0x06, newMode: 0x12 } as const;
/** The box looks at its commands in its main loop: 18 ms at least before the next one. */
export const COMMAND_MS = 20;

/** In the order of their values, from 0. The menu item of each comes from the first one. */
export const POWER_LEVELS = ['low', 'normal', 'high'] as const;
export const POWER_MENU_ITEM = 0x6b;

/** As the display of the box names them. The user programs, from 0x88, may be empty: they are left out. */
export const MODES: ReadonlyMap<number, string> = new Map(
  [
    'Waves',
    'Stroke',
    'Climb',
    'Combo',
    'Intense',
    'Rhythm',
    'Audio 1',
    'Audio 2',
    'Audio 3',
    'Split',
    'Random 1',
    'Random 2',
    'Toggle',
    'Orgasm',
    'Torment',
    'Phase 1',
    'Phase 2',
    'Phase 3',
  ].map((name, index) => [0x76 + index, name]),
);

export const HANDSHAKE = 0x00;
/** The first byte of each answer. */
export const REPLY = { ready: 0x07, written: 0x06, value: 0x22, key: 0x21 } as const;
const REPLY_LENGTHS: ReadonlyMap<number, number> = new Map([
  [REPLY.ready, 1],
  [REPLY.written, 1],
  [REPLY.value, 3],
  [REPLY.key, 3],
]);

export const checksum = (bytes: readonly number[]) => bytes.reduce((sum, byte) => (sum + byte) & 0xff, 0);

const withChecksum = (bytes: readonly number[]) => [...bytes, checksum(bytes)];
const split = (address: number) => [address >> 8, address & 0xff];

export const readRequest = (address: number) => withChecksum([0x3c, ...split(address)]);

/** One to eight bytes. */
export const writeRequest = (address: number, values: readonly number[]) =>
  withChecksum([0x3d + (values.length << 4), ...split(address), ...values]);

/** Asks for a new key. Ours is 0, as most programs do. */
export const keyRequest = () => withChecksum([0x2f, 0x00]);

/** What every byte sent is combined with, from the key that the box gives. Ours would count with its halves swapped. */
export const toKey = (boxKey: number) => 0x00 ^ boxKey ^ 0x55;

export const encrypt = (bytes: readonly number[], key: number) => Uint8Array.from(bytes, (byte) => byte ^ key);

/**
 * Takes the first answer out of what was received, or undefined when it is not whole yet. What cannot be one
 * is dropped, a wrong checksum included.
 */
export function takeReply(received: number[]): number[] | undefined {
  while (received.length > 0) {
    const length = REPLY_LENGTHS.get(received[0]!);
    if (length === undefined) {
      received.shift();
      continue;
    }
    if (received.length < length) return undefined;
    const candidate = received.slice(0, length);
    if (length === 1 || checksum(candidate.slice(0, -1)) === candidate.at(-1)) {
      received.splice(0, length);
      return candidate;
    }
    received.shift();
  }
  return undefined;
}
