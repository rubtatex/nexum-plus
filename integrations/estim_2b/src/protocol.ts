import type { SerialSettings } from '@nexumplus/sdk';

export const SETTINGS: SerialSettings = { baudRate: 9_600 };
/** Commands end with CR, answers with LF. */
export const LINE_FORMAT = { separator: '\n', ending: '\r' };

/** Asks for the status and changes nothing. */
export const READ_STATUS = '';
/** Brings both channels to 0 and changes nothing else, not even the range. */
export const OUTPUTS_OFF = 'K';
/** Selects the low range, which also brings both channels to 0. */
export const LOW_POWER = 'L';
export const HIGH_POWER = 'H';

/** Those of the software of the manufacturer. The box itself takes anything: nothing else may be sent to it. */
export const MAX_LEVEL = 100;
export const MIN_PARAMETER = 2;
export const MAX_PARAMETER = 98;

export type Battery = 'mains' | 'full' | 'medium' | 'low' | 'critical';

/** What the box answers to every command, in the units commands use. */
export interface Status {
  battery: Battery;
  /** Percent. A half when the knob is between two steps. */
  a: number;
  b: number;
  /** The two parameters of the mode. */
  c: number;
  d: number;
  mode: number;
  power: 'high' | 'low';
  joined: boolean;
  firmware: string;
}

/** `battery:A:B:C:D:mode:power:joined:firmware`, or undefined when the line is anything else. */
export function parseStatus(line: string): Status | undefined {
  const fields = line.split(':').map((field) => field.trim());
  const [battery, a, b, c, d, mode, power, joined, firmware] = fields;
  const numbers = [battery, a, b, c, d, mode];
  if (fields.length !== 9 || !numbers.every((field) => /^\d{1,5}$/.test(field ?? ''))) return undefined;
  if ((power !== 'H' && power !== 'L') || (joined !== '0' && joined !== '1') || !firmware) return undefined;
  return {
    battery: toBattery(Number(battery)),
    a: fromWire(a),
    b: fromWire(b),
    c: fromWire(c),
    d: fromWire(d),
    mode: Number(mode),
    power: power === 'H' ? 'high' : 'low',
    joined: joined === '1',
    firmware,
  };
}

/** Values are reported doubled, but sent as they are. */
function fromWire(field: string | undefined): number {
  return Number(field) / 2;
}

function toBattery(reading: number): Battery {
  if (reading > 720) return 'mains';
  if (reading > 550) return 'full';
  if (reading > 525) return 'medium';
  return reading > 500 ? 'low' : 'critical';
}
