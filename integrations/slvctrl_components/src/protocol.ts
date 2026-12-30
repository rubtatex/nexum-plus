import type { SerialSettings } from '@nexumplus/sdk';

/**
 * Lines of text, in two generations of the protocol. A component says its type and lists its attributes; nothing
 * tells their unit, what is dangerous or how to stop.
 */
export const SETTINGS: SerialSettings = { baudRate: 9_600 };

export type Generation = 'legacy' | 'v1';
export type Access = 'ro' | 'rw' | 'wo';

export type ValueType =
  | { kind: 'boolean' }
  | { kind: 'number'; min?: number; max?: number }
  | { kind: 'range'; min: number; max: number }
  | { kind: 'choice'; options: string[] }
  | { kind: 'text' }
  /** Written in a way that is not known here. */
  | { kind: 'unknown' };

export interface ComponentAttribute {
  name: string;
  access: Access;
  type: ValueType;
}

export interface Introduction {
  type: string;
  firmware: string;
  generation: Generation;
}

/** `echo;data;result`. The result may be missing in the legacy protocol, which means success. */
export interface Answer {
  data: string;
  /** The reason of a refusal. */
  error?: string;
}

/** Throws when it is not what a component says of itself. */
export function parseIntroduction(line: string): Introduction {
  const legacy = /^introduce;([^,;]+),(\d+),(\d+)$/.exec(line);
  if (legacy) return { type: legacy[1]!, firmware: legacy[2]!, generation: 'legacy' };
  const { data, error } = parseAnswer(line, 'v1');
  if (error !== undefined) throw new Error(`Introduction refused: ${error}`);
  const fields = parsePairs(data);
  const type = fields.get('type');
  const firmware = fields.get('fw');
  const isNumbered = [firmware, fields.get('protocol')].every((value) => value !== undefined && /^\d+$/.test(value));
  if (!line.startsWith('introduce;') || !type || !firmware || !isNumbered) throw new Error('Incomplete introduction');
  return { type, firmware, generation: 'v1' };
}

export function parseAnswer(line: string, generation: Generation): Answer {
  const [, data = '', result, ...rest] = line.split(';');
  if (rest.length > 0) throw new Error('Malformed answer');
  if (generation === 'legacy') {
    if (result === undefined || result === 'ok') return { data };
    const [word, ...reason] = result.split(',');
    if (word !== 'error') throw new Error('Malformed answer');
    return { data, error: reason.join(',') || 'no reason given' };
  }
  const fields = parsePairs(result ?? '');
  const status = fields.get('status');
  if (status === 'ok') return { data };
  if (status !== 'error') throw new Error('Malformed answer');
  return { data, error: fields.get('reason') || 'no reason given' };
}

/** `name:value,name:value`. What has no name is dropped; the first of a name wins. */
export function parsePairs(text: string): Map<string, string> {
  const pairs = new Map<string, string>();
  for (const item of text.split(',')) {
    const at = item.indexOf(':');
    const name = item.slice(0, at);
    if (at > 0 && !pairs.has(name)) pairs.set(name, item.slice(at + 1));
  }
  return pairs;
}

/** From the data of the answer to `attributes`. A definition that does not have the right shape is dropped. */
export function parseAttributes(data: string, generation: Generation): ComponentAttribute[] {
  const attributes: ComponentAttribute[] = [];
  for (const [name, definition] of parsePairs(data)) {
    const parts = /^(ro|rw|wo)\[(.+)\]$/.exec(definition);
    if (parts) attributes.push({ name, access: parts[1] as Access, type: parseType(parts[2]!, generation) });
  }
  return attributes;
}

function parseType(text: string, generation: Generation): ValueType {
  if (text === 'bool') return { kind: 'boolean' };
  if (text === 'int' || text === 'float') return { kind: 'number' };
  if (text === 'str') return { kind: 'text' };
  if (generation === 'legacy') {
    const range = /^(\d+)-(\d+)$/.exec(text);
    return range ? toRange(range) : toChoice(text);
  }
  const range = /^int\((\d+)\.\.(\d+)\)$/.exec(text);
  if (range) return toRange(range);
  // Known, but nothing says how fine its steps are: it is only read.
  const decimals = /^float\((-?[\d.]+?)\.\.(-?[\d.]+)\)$/.exec(text);
  if (decimals) return { kind: 'number', min: Number(decimals[1]), max: Number(decimals[2]) };
  const choice = /^(?:str|int)\(([^()]*)\)$/.exec(text);
  return choice ? toChoice(choice[1]!) : { kind: 'unknown' };
}

function toRange([, min, max]: RegExpExecArray): ValueType {
  const range = { min: Number(min), max: Number(max) };
  // With a single value there is nothing to drive.
  return range.min < range.max ? { kind: 'range', ...range } : { kind: 'number' };
}

function toChoice(text: string): ValueType {
  const options = [...new Set(text.split('|'))].filter((option) => option !== '');
  return options.length > 0 ? { kind: 'choice', options } : { kind: 'unknown' };
}

export const setCommand = (name: string, value: string, generation: Generation) =>
  generation === 'legacy' ? `set-${name} ${value}` : `set ${name} ${value}`;

/** The value the component says it now has. */
export const readSetValue = (data: string, generation: Generation) =>
  generation === 'legacy' ? data : (parsePairs(data).get('value') ?? '');
