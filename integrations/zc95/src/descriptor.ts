import type { Attribute, Capability, CapabilityRole, CapabilityValue, DeviceDescriptor } from '@nexumplus/sdk';
import type { MenuItem, Pattern } from './patterns.ts';
import { CHANNELS } from './protocol.ts';

/** The value of `pattern` when nothing runs. */
export const OFF = 'off';

/** What the server accepts. */
const MAX_CAPABILITIES = 256;
const MAX_OPTIONS = 256;
const MAX_LABEL_LENGTH = 128;

/** What a capability that only exists in one pattern stands for. */
export type Control = { pattern: Pattern } & ({ item: MenuItem } | { button: true });

export interface BoxDescription {
  descriptor: DeviceDescriptor;
  /** By value of `pattern`. */
  patterns: ReadonlyMap<string, Pattern>;
  /** By capability. */
  controls: ReadonlyMap<string, Control>;
}

export interface BoxIdentity {
  key: string;
  serialNumber?: string | undefined;
}

export const channelKey = (channel: number) => `channel_${channel}`;

/** `pattern` starts what it selects, and each pattern brings its own settings. */
export function describeBox({ key, serialNumber }: BoxIdentity, list: readonly Pattern[]): BoxDescription {
  const patterns = new Map<string, Pattern>();
  const keys = new Set<string>();
  const controls = new Map<string, Control>();
  const settings: Capability[] = [];
  const room = MAX_CAPABILITIES - CHANNELS.length - 1;

  for (const pattern of list.slice(0, MAX_OPTIONS - 1)) {
    // By name: numbers change when a script is added to the box.
    const value = firstFree(cut(pattern.name), (name) => name === OFF || patterns.has(name), ' ');
    patterns.set(value, pattern);
    const prefix = firstFree(toKey(pattern.name), (name) => keys.has(name), '_');
    keys.add(prefix);
    const add = (suffix: string, control: Control, describe: (base: CapabilityBase) => Capability) => {
      const capability = `${prefix}__${suffix}`;
      if (settings.length >= room || controls.has(capability)) return;
      controls.set(capability, control);
      settings.push(describe({ key: capability, group: 'Pattern', when: { capability: 'pattern', in: [value] } }));
    };
    for (const item of pattern.items) add(`${item.id}`.replace('-', 'm'), { pattern, item }, (base) => describeItem(base, item));
    if (pattern.button) {
      add('button', { pattern, button: true }, (base) => ({
        ...base,
        name: cut(pattern.button),
        kind: 'action',
        role: 'other',
        // It may release a shock, at the level of the channel.
        sensitivity: 'high',
        duration: { min: 100, max: 2_000, default: 200 },
        limits: { maxActiveMs: null },
        linkLoss: 'unknown',
        safeValue: null,
      }));
    }
  }

  const descriptor: DeviceDescriptor = {
    key,
    name: 'ZC95',
    info: { model: 'ZC95', ...(serialNumber !== undefined && { serialNumber }) },
    attributes: CHANNELS.flatMap((channel): Attribute[] => [
      { key: `dial_${channel}`, name: `Dial ${channel}`, role: 'other', kind: 'number', unit: '%', min: 0, max: 100 },
      { key: `output_${channel}`, name: `Output ${channel}`, role: 'other', kind: 'number', unit: '%', min: 0, max: 100 },
    ]),
    capabilities: [
      ...CHANNELS.map(
        (channel): Capability => ({
          key: channelKey(channel),
          name: `Channel ${channel}`,
          kind: 'level',
          role: 'estim_intensity',
          sensitivity: 'high',
          group: 'Channels',
          ...(patterns.size > 0 && { when: { capability: 'pattern', in: [...patterns.keys()] } }),
          min: 0,
          max: 100,
          step: 1,
          unit: '%',
          safeValue: 0,
          limits: { max: 100, maxRise: 20 },
          initialLimit: { max: 50 },
          // Its documentation only says that it stops when a wireless link is lost.
          linkLoss: 'unknown',
        }),
      ),
      {
        key: 'pattern',
        name: 'Pattern',
        kind: 'choice',
        role: 'mode',
        // Always starts with every channel at zero.
        sensitivity: 'low',
        group: 'Pattern',
        options: [{ value: OFF, label: 'Off' }, ...[...patterns.keys()].map((value) => ({ value, label: value }))],
        safeValue: OFF,
        linkLoss: 'unknown',
      },
      ...settings,
    ],
  };
  return { descriptor, patterns, controls };
}

type CapabilityBase = Required<Pick<Capability, 'key' | 'group' | 'when'>>;

function describeItem(base: CapabilityBase, item: MenuItem): Capability {
  const name = cut(item.title);
  if (item.type === 'choice') {
    const options = item.choices.slice(0, MAX_OPTIONS).map((choice) => ({ value: `${choice.id}`, label: cut(choice.name) }));
    return { ...base, name, kind: 'choice', role: 'mode', sensitivity: 'low', options, safeValue: null };
  }
  const { min, max, step } = item;
  const unit = (item.unit === 'us' ? 'µs' : item.unit.trim()).slice(0, 16);
  const range = { min, max, step, ...(unit && { unit }), safeValue: null };
  // A longer pulse carries more: this raises what is felt without touching the level.
  return unit === 'µs'
    ? { ...base, name, kind: 'number', role: 'pulse_width', ...range, sensitivity: 'high', limits: { max }, linkLoss: 'unknown' }
    : { ...base, name, kind: 'number', role: roleOf(unit), ...range, sensitivity: 'low' };
}

function roleOf(unit: string): CapabilityRole {
  return /^(m|k)?hz$/i.test(unit) ? 'frequency' : 'other';
}

/** What the server is told of a menu value. */
export function toValue(item: MenuItem, value: number): CapabilityValue {
  return item.type === 'choice' ? `${value}` : value;
}

function toKey(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  return /^[a-z]/.test(slug) ? slug : `p_${slug}`;
}

function firstFree(wanted: string, isTaken: (name: string) => boolean, separator: string): string {
  let name = wanted;
  for (let count = 2; isTaken(name); count += 1) name = `${wanted}${separator}${count}`;
  return name;
}

function cut(text: string): string {
  return text.trim().slice(0, MAX_LABEL_LENGTH - 8);
}
