import { BLUEPRINT_LIMITS as LIMITS } from '../api/limits.ts';
import { parseDuration, parseTarget, parseTime } from '../automations/content.ts';
import type { KnownDevice } from '../devices/known.ts';
import type { AttributeKind, CapabilityKind } from './kinds.ts';

export const INPUT_TYPES = ['device', 'capability', 'attribute', 'automation', 'number', 'duration', 'time', 'text', 'boolean', 'choice'] as const;
export type InputType = (typeof INPUT_TYPES)[number];

export type InputValue = string | number | boolean;

/** One thing to fill in. What does not go with its type is absent. */
export interface BlueprintInput {
  key: string;
  name: string;
  description?: string;
  type: InputType;
  /** Never for a device or something of it: nobody but the person who fills it in chooses what is driven. */
  default?: InputValue;
  /** Of a device: the id of its integration, and a kind of capability it must have. */
  integration?: string;
  has?: CapabilityKind;
  /** Of a capability or an attribute. */
  kinds?: (CapabilityKind | AttributeKind)[];
  /** Of a capability, an attribute or a number. */
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  shortest?: string;
  longest?: string;
  maxLength?: number;
  options?: { value: InputValue; label: string }[];
  /** A capability the actions write to, rather than only look at. */
  drives?: boolean;
}

/** `!input box` in the text of a blueprint: stands for what a person will choose. */
export class InputReference {
  readonly key: string;
  constructor(key: string) {
    this.key = key;
  }
}

/** Why a value cannot go in an input, whatever the devices. */
export function mistakeIn(input: BlueprintInput, value: unknown): { code: string; message: string } | undefined {
  const wrong = (message: string, code = 'invalid_value') => ({ code, message });
  switch (input.type) {
    case 'device':
    case 'automation':
      return typeof value === 'string' && /^[a-z0-9_]{1,80}$/.test(value) ? undefined : wrong(`It takes the id of a ${input.type}: living_room_box`, 'invalid_target');
    case 'capability':
    case 'attribute':
      return parseTarget(value) ? undefined : wrong('It takes a device and a key: living_room_box.level', 'invalid_target');
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return wrong('It takes a number');
      const { min = -Infinity, max = Infinity, step } = input;
      if (value < min || value > max) return wrong(`It goes from ${min} to ${max}`, 'value_out_of_range');
      const steps = step === undefined ? 0 : (value - (input.min ?? 0)) / step;
      return Math.abs(steps - Math.round(steps)) < 1e-6 ? undefined : wrong(`It goes by steps of ${step}`);
    }
    case 'duration': {
      const ms = parseDuration(value);
      if (ms === undefined) return wrong('It takes a duration such as 10s, 1m30s or 500ms', 'invalid_duration');
      const [shortest, longest] = [parseDuration(input.shortest) ?? 0, parseDuration(input.longest) ?? Infinity];
      if (ms >= shortest && ms <= longest) return undefined;
      return wrong(`It goes from ${input.shortest ?? '0s'} to ${input.longest ?? 'any duration'}`, 'invalid_duration');
    }
    case 'time':
      return parseTime(value) === undefined ? wrong('It takes a time of day such as "07:30"', 'invalid_time') : undefined;
    case 'text': {
      const max = input.maxLength ?? LIMITS.textLength;
      return typeof value === 'string' && value.length <= max ? undefined : wrong(`It takes a text of ${max} characters at most`);
    }
    case 'boolean':
      return typeof value === 'boolean' ? undefined : wrong('It takes true or false');
    case 'choice':
      return input.options?.some((option) => option.value === value) ? undefined : wrong('It is not one of the choices');
  }
}

/** Whether what was chosen is what the blueprint asks for. One that is not known is told of by whatever uses it. */
export function isOfTheKindAsked(input: BlueprintInput, value: InputValue, known: (device: string) => KnownDevice | undefined): boolean {
  if (input.type === 'device') {
    const device = known(String(value));
    if (!device) return true;
    if (input.integration !== undefined && device.integrationId !== input.integration) return false;
    return input.has === undefined || device.descriptor.capabilities.some(({ kind }) => kind === input.has);
  }
  if (input.type !== 'capability' && input.type !== 'attribute') return true;
  const target = parseTarget(value);
  const descriptor = target && known(target.device)?.descriptor;
  const list = input.type === 'capability' ? descriptor?.capabilities : descriptor?.attributes;
  const found = list?.find(({ key }) => key === target?.key);
  if (!found) return true;
  if (input.kinds && !input.kinds.includes(found.kind)) return false;
  return input.unit === undefined || ('unit' in found && found.unit === input.unit);
}
