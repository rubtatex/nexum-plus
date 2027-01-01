import type { Capability, CapabilityValue, DeviceDescriptor } from '@nexumplus/sdk';
import { MODES, PARAMETERS } from './modes.ts';
import { HIGH_POWER, LOW_POWER, MAX_LEVEL, MAX_PARAMETER, MIN_PARAMETER, type Status } from './protocol.ts';

/** One exchange takes about 40 ms at this speed, and both channels share the line. */
const MIN_COMMAND_INTERVAL_MS = 100;

export function describeBox(entryId: string): DeviceDescriptor {
  return {
    key: `${entryId}:box`,
    name: '2B',
    info: { manufacturer: 'E-Stim Systems', model: '2B' },
    minCommandIntervalMs: MIN_COMMAND_INTERVAL_MS,
    attributes: [
      {
        key: 'battery',
        name: 'Battery',
        role: 'battery',
        kind: 'choice',
        options: [
          { value: 'mains', label: 'On mains' },
          { value: 'full', label: 'Full' },
          { value: 'medium', label: 'Medium' },
          { value: 'low', label: 'Low' },
          { value: 'critical', label: 'Critical' },
        ],
      },
      { key: 'joined', name: 'Channels joined', role: 'status', kind: 'boolean' },
    ],
    capabilities: [
      describeChannel('A'),
      describeChannel('B'),
      {
        key: 'mode',
        name: 'Mode',
        kind: 'choice',
        role: 'mode',
        sensitivity: 'low',
        group: 'Settings',
        options: [...MODES],
        safeValue: null,
      },
      ...PARAMETERS.map(
        ({ key, name, role, modes }): Capability => ({
          key,
          name,
          kind: 'number',
          role,
          sensitivity: 'low',
          group: 'Settings',
          when: { capability: 'mode', in: modes },
          min: MIN_PARAMETER,
          max: MAX_PARAMETER,
          step: 1,
          safeValue: null,
        }),
      ),
      {
        key: 'power',
        name: 'Power range',
        kind: 'choice',
        role: 'range',
        sensitivity: 'high',
        group: 'Settings',
        options: [
          { value: 'low', label: 'Low' },
          { value: 'high', label: 'High' },
        ],
        safeValue: 'low',
        limits: { maxActiveMs: null },
        linkLoss: 'unknown',
      },
    ],
  };
}

function describeChannel(letter: 'A' | 'B'): Capability {
  return {
    key: `channel_${letter.toLowerCase()}`,
    name: `Channel ${letter}`,
    kind: 'level',
    role: 'estim_intensity',
    sensitivity: 'high',
    group: 'Channels',
    min: 0,
    max: MAX_LEVEL,
    step: 1,
    unit: '%',
    safeValue: 0,
    limits: { max: MAX_LEVEL, maxRise: 20 },
    initialLimit: { max: 50 },
    // Nothing says that the box notices. It also works without a computer, so it probably goes on.
    linkLoss: 'unknown',
  };
}

/** The line that gives this value to a capability. Throws rather than give one the box should never get. */
export function toCommand(capability: string, value: CapabilityValue): string {
  switch (capability) {
    case 'channel_a':
      return `A${toWire(value, 0, MAX_LEVEL)}`;
    case 'channel_b':
      return `B${toWire(value, 0, MAX_LEVEL)}`;
    case 'power':
      return value === 'high' ? HIGH_POWER : LOW_POWER;
    case 'mode': {
      const number = MODES.findIndex((mode) => mode.value === value);
      if (number >= 0) return `M${number}`;
      break;
    }
    default: {
      const parameter = PARAMETERS.find(({ key }) => key === capability);
      if (parameter) return `${parameter.slot.toUpperCase()}${toWire(value, MIN_PARAMETER, MAX_PARAMETER)}`;
    }
  }
  throw new Error(`Nothing to send for "${capability}"`);
}

/** The server already checks, but the box does not: it would take 101. */
function toWire(value: CapabilityValue, min: number, max: number): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max) return value;
  throw new RangeError(`Not a whole number from ${min} to ${max}: ${value}`);
}

/** Every capability has a value: null for a parameter of another mode, and for a mode that is not known. */
export function toCapabilities(status: Status): Record<string, CapabilityValue> {
  const mode = MODES[status.mode]?.value ?? null;
  return {
    channel_a: status.a,
    channel_b: status.b,
    mode,
    power: status.power,
    ...Object.fromEntries(
      PARAMETERS.map(({ key, slot, modes }) => [key, mode !== null && modes.includes(mode) ? status[slot] : null]),
    ),
  };
}
