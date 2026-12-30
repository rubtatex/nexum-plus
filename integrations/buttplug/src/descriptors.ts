import type {
  Attribute,
  AttributeRole,
  Capability,
  CapabilityRole,
  DeviceDescriptor,
  Sensitivity,
} from '@nexumplus/sdk';
import type { KnownToy } from './identity.ts';
import type { Toy, ToyOutput, ToySensor } from './toy.ts';

const DEFAULT_INTERVAL_MS = 50;
const MAX_INTERVAL_MS = 1_000;
/** Intiface has no way to stop a move, and only another move may replace it: it must end soon by itself. */
const MOVE = { min: 100, max: 10_000, default: 1_000 };

interface OutputType {
  key: string;
  name: string;
  role: CapabilityRole;
  sensitivity: Sensitivity;
  /** The least time to go from nothing to the maximum, in seconds. */
  riseSeconds?: number;
  /** It is somewhere rather than at some strength: no value is safer than staying there. */
  isPlace?: boolean;
}

/**
 * Pumps and squeezing toys are both `Constrict` since version 4: a slow rise is for the former. `Oscillate`
 * and moves include machines that penetrate, which the protocol does not tell from harmless ones.
 */
const OUTPUT_TYPES: Record<string, OutputType> = {
  Vibrate: { key: 'vibrate', name: 'Vibration', role: 'vibration', sensitivity: 'low' },
  Rotate: { key: 'rotate', name: 'Rotation', role: 'rotation', sensitivity: 'low' },
  Oscillate: { key: 'oscillate', name: 'Oscillation', role: 'oscillation', sensitivity: 'high' },
  Constrict: { key: 'constrict', name: 'Constriction', role: 'constriction', sensitivity: 'high', riseSeconds: 3 },
  Inflate: { key: 'inflate', name: 'Inflation', role: 'inflation', sensitivity: 'critical', riseSeconds: 10 },
  Temperature: { key: 'temperature', name: 'Heat', role: 'heat', sensitivity: 'critical', riseSeconds: 10 },
  // Goes there as fast as it can: without a limit, one command would be one blow.
  Position: { key: 'position', name: 'Position', role: 'stroke', sensitivity: 'high', riseSeconds: 1, isPlace: true },
  Spray: { key: 'spray', name: 'Spray', role: 'fluid', sensitivity: 'low' },
  Led: { key: 'light', name: 'Light', role: 'light', sensitivity: 'none' },
};
const MOVE_TYPE: OutputType = { key: 'stroke', name: 'Stroke', role: 'stroke', sensitivity: 'high' };

const SENSOR_TYPES: Record<string, { key: string; name: string; role: AttributeRole; unit?: string }> = {
  Battery: { key: 'battery', name: 'Battery', role: 'battery', unit: '%' },
  Rssi: { key: 'signal', name: 'Signal', role: 'signal', unit: 'dBm' },
  RSSI: { key: 'signal', name: 'Signal', role: 'signal', unit: 'dBm' },
  Pressure: { key: 'pressure', name: 'Pressure', role: 'pressure' },
  Button: { key: 'button', name: 'Button', role: 'contact' },
};
const OTHER_SENSOR = { key: 'sensor', name: 'Sensor', role: 'other' } as const;

/** Every fixed name above, for the test of the translations. */
export const NAMES = [...Object.values(OUTPUT_TYPES), MOVE_TYPE, ...Object.values(SENSOR_TYPES), OTHER_SENSOR].map(
  ({ name }) => name,
);

export interface DescribedToy {
  descriptor: DeviceDescriptor;
  outputs: Map<string, ToyOutput>;
  /** By attribute, with which number of a reading it is. */
  sensors: Map<string, { sensor: ToySensor; position: number }>;
  /** Types nobody can say anything of: never driven. */
  unknown: string[];
}

export function describeToy(address: string, toy: Toy, { number }: KnownToy): DescribedToy {
  const outputs = new Map<string, ToyOutput>();
  const sensors: DescribedToy['sensors'] = new Map();
  const capabilities: Capability[] = [];
  const attributes: Attribute[] = [];
  const unknown: string[] = [];
  const names = new Names();

  for (const output of toy.outputs) {
    const type = output.duration ? MOVE_TYPE : OUTPUT_TYPES[output.type];
    if (!type) {
      unknown.push(output.type);
    } else if (output.max > Math.max(0, output.min)) {
      const label = names.next(type, output);
      outputs.set(label.key, output);
      capabilities.push(describeOutput(output, type, label));
    }
  }
  for (const sensor of toy.sensors) {
    const type = SENSOR_TYPES[sensor.type] ?? OTHER_SENSOR;
    for (const [position, range] of sensor.ranges.entries()) {
      const label = names.next(type, sensor);
      sensors.set(label.key, { sensor, position });
      const base = { ...label, role: type.role };
      attributes.push(
        sensor.type === 'Button'
          ? { ...base, kind: 'boolean' }
          : { ...base, kind: 'number', ...('unit' in type && { unit: type.unit }), ...range },
      );
    }
  }

  return {
    descriptor: {
      // The address rather than the entry, so that a server removed then added again gives the same toys.
      key: `${address} ${toy.name.slice(0, 100)} ${number}`,
      name: (toy.label ?? toy.name).slice(0, 64),
      info: { model: toy.name },
      minCommandIntervalMs: Math.min(Math.max(DEFAULT_INTERVAL_MS, toy.gapMs), MAX_INTERVAL_MS),
      attributes,
      capabilities,
    },
    outputs,
    sensors,
    unknown,
  };
}

function describeOutput(output: ToyOutput, type: OutputType, label: { key: string; name: string }): Capability {
  const { role, sensitivity, riseSeconds, isPlace = false } = type;
  const { max, duration } = output;
  const min = duration ? output.min : Math.min(0, output.min);
  const isSensitive = sensitivity === 'high' || sensitivity === 'critical';
  // Intiface stops everything when Nexum+ leaves, but what a toy does without Intiface depends on the toy.
  const base = { ...label, role, sensitivity, ...(isSensitive && { linkLoss: 'unknown' as const }) };

  if (duration) {
    const shortest = Math.min(Math.max(MOVE.min, duration.min), MOVE.max);
    const longest = Math.max(shortest, Math.min(MOVE.max, duration.max));
    return {
      ...base,
      kind: 'position',
      min,
      max,
      step: 1,
      duration: { min: shortest, max: longest, default: Math.min(Math.max(MOVE.default, shortest), longest) },
      safeValue: null,
      limits: { max },
    };
  }
  if (min === 0 && max === 1 && !isPlace) {
    return { ...base, kind: 'toggle', safeValue: false, ...(isSensitive && { limits: { maxActiveMs: null } }) };
  }
  return {
    ...base,
    kind: 'level',
    min,
    max,
    step: 1,
    safeValue: isPlace ? null : 0,
    ...(isSensitive && {
      limits: {
        max,
        ...(riseSeconds !== undefined && { maxRise: max / riseSeconds }),
      },
    }),
  };
}

/** Keys count the features of a type, since their indexes differ from one version of Intiface to the next. */
class Names {
  readonly #counts = new Map<string, number>();
  readonly #used = new Set<string>();

  next({ key, name }: { key: string; name: string }, { type, description }: { type: string; description: string }) {
    const count = (this.#counts.get(key) ?? 0) + 1;
    this.#counts.set(key, count);
    // What Intiface writes when it knows nothing more than the type.
    const isTelling = !['', 'n/a', type.toLowerCase()].includes(description.toLowerCase());
    const wanted = isTelling && !this.#used.has(description) ? description.slice(0, 64) : numbered(name, count, ' ');
    this.#used.add(wanted);
    return { key: numbered(key, count, '_'), name: wanted };
  }
}

function numbered(text: string, count: number, separator: string): string {
  return count === 1 ? text : `${text}${separator}${count}`;
}

/** The server itself, to look for toys that were never seen. */
export function describeServer(address: string): DeviceDescriptor {
  return {
    key: `${address} server`,
    name: 'Intiface',
    info: { model: 'Intiface' },
    attributes: [
      { key: 'searching', name: 'Searching', role: 'status', kind: 'boolean' },
      { key: 'toys', name: 'Connected toys', role: 'other', kind: 'number', min: 0 },
    ],
    capabilities: [
      {
        key: 'search',
        name: 'Search for toys',
        kind: 'action',
        role: 'other',
        sensitivity: 'none',
        duration: { min: 5_000, max: 60_000, default: 30_000 },
        safeValue: null,
      },
    ],
  };
}
