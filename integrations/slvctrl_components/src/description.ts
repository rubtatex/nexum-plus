import { CommandRefusal } from '@nexumplus/sdk';
import type { Attribute, Capability, CapabilityValue, DeviceDescriptor, ReportedValues } from '@nexumplus/sdk';
import { parseAnswer, parseAttributes, parseIntroduction } from './protocol.ts';
import type { ComponentAttribute, Introduction, ValueType } from './protocol.ts';

/** What a component said of itself, as received: enough to describe it while it is not there. */
export interface Announcement {
  introduction: string;
  attributes: string;
}

/** One attribute of the component, as a capability when it can be driven, otherwise as an attribute. */
export interface Field {
  /** Unique on the device, from the name. */
  key: string;
  source: ComponentAttribute;
  attribute?: Attribute;
  capability?: Capability;
}

export interface Description {
  introduction: Introduction;
  fields: Field[];
}

const MAX_FIELDS = 200;
const MAX_LABEL_LENGTH = 128;
const MAX_TEXT_LENGTH = 64;
/** From the lowest to the highest value. */
const FULL_RISE_S = 4;

/** Throws when it does not come from a component. */
export function describeComponent({ introduction: line, attributes }: Announcement): Description {
  const introduction = parseIntroduction(line);
  const { data, error } = parseAnswer(attributes, introduction.generation);
  if (error !== undefined) throw new Error(`Attributes refused: ${error}`);
  const keys = new Set<string>();
  const fields = parseAttributes(data, introduction.generation)
    .slice(0, MAX_FIELDS)
    .map((source) => toField(source, keys));
  return { introduction, fields };
}

export const toDescriptor = (entryId: string, { introduction, fields }: Description): DeviceDescriptor => ({
  key: `${entryId}:component`,
  name: toName(introduction),
  info: { manufacturer: 'SlvCtrl+', model: introduction.type, firmware: introduction.firmware },
  // A command and its answer take about 60 ms at this speed.
  minCommandIntervalMs: 100,
  attributes: fields.flatMap(({ attribute }) => attribute ?? []),
  capabilities: fields.flatMap(({ capability }) => capability ?? []),
});

export const toName = ({ type }: Introduction) => type.slice(0, 64);

/** Of the answer to `status`, by name. An empty value is one that the component does not know. */
export function toValues(fields: readonly Field[], status: ReadonlyMap<string, string>): Required<ReportedValues> {
  const values: Required<ReportedValues> = { attributes: {}, capabilities: {} };
  for (const { key, source, attribute, capability } of fields) {
    const value = decode(source.type, status.get(source.name) ?? '');
    if (attribute) values.attributes[key] = value;
    if (capability) values.capabilities[key] = value;
  }
  return values;
}

export function decode(type: ValueType, text: string): CapabilityValue {
  if (text === '') return null;
  switch (type.kind) {
    case 'boolean':
      return text === '1';
    case 'number':
    case 'range':
      return Number.isFinite(Number(text)) ? Number(text) : null;
    case 'choice':
      return type.options.includes(text) ? text : null;
    default:
      return text;
  }
}

/** Throws for a text that the protocol cannot carry. */
export function encode(value: CapabilityValue): string {
  if (typeof value === 'boolean') return value ? '1' : '0';
  const text = String(value);
  if (text === '' || /[;:,\p{Cc}]/u.test(text)) {
    throw new CommandRefusal('invalid_text', 'This text cannot be sent');
  }
  return text;
}

/**
 * Nothing says what a component does to people: everything that can be written may hurt. What goes back to the
 * lowest value, or to false, does so at a stop; a choice or a text is left as it is. Whoever knows the
 * component may choose otherwise.
 */
function toField(source: ComponentAttribute, keys: Set<string>): Field {
  const { access, type } = source;
  const key = toKey(source.name, keys);
  const base = { key, name: source.name.slice(0, MAX_LABEL_LENGTH) };
  const driven = { ...base, role: 'other', sensitivity: 'high', linkLoss: 'unknown', isAdjustable: true } as const;
  const isWritable = access !== 'ro';

  if (isWritable && type.kind === 'range') {
    const { min, max } = type;
    const limits = { max, maxRise: (max - min) / FULL_RISE_S };
    return { key, source, capability: { ...driven, kind: 'level', min, max, step: 1, safeValue: min, limits } };
  }
  const limits = { maxActiveMs: null };
  if (isWritable && type.kind === 'boolean') {
    return { key, source, capability: { ...driven, kind: 'toggle', safeValue: false, limits } };
  }
  if (isWritable && type.kind === 'choice') {
    const options = toOptions(type.options);
    return { key, source, capability: { ...driven, kind: 'choice', options, safeValue: null, limits } };
  }
  if (isWritable && type.kind === 'text') {
    return { key, source, capability: { ...driven, kind: 'text', maxLength: MAX_TEXT_LENGTH, safeValue: null, limits } };
  }

  // Without known bounds, a number that can be written is only shown.
  if (access === 'wo') return { key, source };
  const read = { ...base, role: 'other' } as const;
  switch (type.kind) {
    case 'boolean':
      return { key, source, attribute: { ...read, kind: 'boolean' } };
    case 'number':
    case 'range': {
      const { min, max } = type;
      const bounds = { ...(min !== undefined && { min }), ...(max !== undefined && { max }) };
      return { key, source, attribute: { ...read, kind: 'number', ...bounds } };
    }
    case 'choice':
      return { key, source, attribute: { ...read, kind: 'choice', options: toOptions(type.options) } };
    default:
      return { key, source, attribute: { ...read, kind: 'text' } };
  }
}

const toOptions = (options: readonly string[]) =>
  options.map((value) => ({ value, label: value.slice(0, MAX_LABEL_LENGTH) }));

/** `airFlow` gives `air_flow`. Always the same for the same list. */
function toKey(name: string, taken: Set<string>): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  const base = /^[a-z]/.test(words) ? words : `value_${words}`;
  let key = base;
  for (let count = 2; taken.has(key); count += 1) key = `${base}_${count}`;
  taken.add(key);
  return key;
}
