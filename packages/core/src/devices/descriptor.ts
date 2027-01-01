import type { Attribute, Capability, DeviceCard, DeviceDescriptor, Option, Sensitivity } from '@nexumplus/sdk';
import { Value } from 'typebox/value';
import { DescriptorSchema } from '../api/device-schemas.ts';
import type { AdjustmentRecord } from '../storage/storage.ts';
import { ceilingFloor, isNumeric, requireValue } from './values.ts';

const DEFAULT_COMMAND_INTERVAL_MS = 50;
/** The server is not there to keep up with single pulses. */
const MIN_FRAME_MS = 20;

export type CompleteDescriptor = Required<DeviceDescriptor>;

/** From this level on, limits and the behaviour without a link must be known. */
export function isSensitive(sensitivity: Sensitivity): boolean {
  return sensitivity === 'high' || sensitivity === 'critical';
}

/**
 * Checks what an integration says about a device, and returns a copy it cannot change afterwards.
 * Throws with the reason: a device whose limits are not known must not be driven.
 */
export function parseDescriptor(input: unknown): CompleteDescriptor {
  // The copy also drops what JSON cannot hold, such as undefined.
  const descriptor: unknown = JSON.parse(JSON.stringify(input));
  if (!Value.Check(DescriptorSchema, descriptor)) {
    throw new Error(`Invalid device description: ${explain(descriptor)}`);
  }
  const { attributes = [], capabilities = [], cards = [] } = descriptor;
  requireUnique(attributes.map(({ key }) => key), 'attribute');
  requireUnique(capabilities.map(({ key }) => key), 'capability');
  requireUnique(cards.map(({ key }) => key), 'card');
  for (const attribute of attributes) checkAttribute(attribute);
  for (const capability of capabilities) checkCapability(capability, capabilities);
  for (const card of cards) checkCard(card, attributes, capabilities);
  return {
    key: descriptor.key,
    name: descriptor.name,
    info: descriptor.info ?? {},
    attributes,
    capabilities,
    cards,
    minCommandIntervalMs: descriptor.minCommandIntervalMs ?? DEFAULT_COMMAND_INTERVAL_MS,
    playsAudio: descriptor.playsAudio ?? false,
  };
}

/** Capabilities whose patterns only the driver knows how to play. */
export function needsDriverPlay({ capabilities }: CompleteDescriptor): Capability | undefined {
  return capabilities.find((capability) => 'pattern' in capability && capability.pattern !== undefined);
}

/** Sensitive capabilities that nothing brings back to safety unless the driver knows how to stop. */
export function needsDriverStop({ capabilities }: CompleteDescriptor): Capability | undefined {
  return capabilities.find(({ sensitivity, safeValue }) => isSensitive(sensitivity) && safeValue === null);
}

/**
 * The description with what someone chose for adjustable capabilities. A choice that no longer suits what the
 * integration declares is left out.
 */
export function adjustDescriptor(
  descriptor: CompleteDescriptor,
  adjustments: ReadonlyMap<string, AdjustmentRecord>,
): CompleteDescriptor {
  const { capabilities } = descriptor;
  const adjusted = capabilities.map((capability) => {
    const adjustment = adjustments.get(capability.key);
    if (!adjustment || !capability.isAdjustable) return capability;
    try {
      return adjustCapability(capability, adjustment, capabilities);
    } catch {
      return capability;
    }
  });
  return { ...descriptor, capabilities: adjusted };
}

/** Throws when it does not suit the capability. */
export function adjustCapability(
  capability: Capability,
  { safeValue, sensitivity = capability.sensitivity }: AdjustmentRecord,
  all: readonly Capability[],
): Capability {
  const adjusted = { ...capability, sensitivity };
  if (safeValue !== undefined && safeValue !== capability.safeValue) {
    // Whether the device could take a text is only known by trying.
    if (safeValue !== null && capability.kind === 'text') throw new Error('No text is known to be safe');
    adjusted.safeValue = safeValue === null ? null : requireValue(capability, safeValue);
    // What it does by itself is about the value declared.
    if (capability.linkLoss === 'stops') adjusted.linkLoss = 'unknown';
  }
  // Only the limits in force matter by now.
  checkCapability({ ...adjusted, initialLimit: undefined }, all);
  return adjusted;
}

function explain(descriptor: unknown): string {
  const errors = Value.Errors(DescriptorSchema, descriptor);
  // Errors about a union come last and say the least.
  const [first] = errors;
  return first ? `${first.instancePath || '/'} ${first.message}` : 'unknown reason';
}

function checkAttribute(attribute: Attribute): void {
  if (attribute.kind === 'choice') requireUnique(attribute.options.map(({ value }) => value), 'option');
}

/** A block names what the same description has. */
function checkCard(card: DeviceCard, attributes: readonly Attribute[], capabilities: readonly Capability[]): void {
  if (card.type !== 'blocks') return;
  for (const block of card.blocks.flatMap((block) => (block.type === 'group' ? block.blocks : [block]))) {
    const [named, known]: [string[], readonly { key: string }[]] =
      block.type === 'capabilities'
        ? [block.capabilities, capabilities]
        : block.type === 'attributes'
          ? [block.attributes, attributes]
          : [[], []];
    const unknown = named.find((key) => !known.some((item) => item.key === key));
    if (unknown !== undefined) throw new Error(`Card "${card.key}": this device has no "${unknown}" among its ${block.type}`);
  }
}

function checkCapability(capability: Capability, all: readonly Capability[]): void {
  const { key, limits, initialLimit, safeValue, when } = capability;
  const fail = (reason: string): never => {
    throw new Error(`Capability "${key}": ${reason}`);
  };

  if (isNumeric(capability)) {
    const { min, max } = capability;
    if (min >= max) fail('min must be lower than max');
    if (typeof safeValue === 'number' && (safeValue < min || safeValue > max)) fail('safeValue is out of range');
    if (limits?.max !== undefined) {
      if (limits.max > max) fail('limits.max is above max');
      if (limits.max < ceilingFloor(capability)) fail('limits.max is below the safe or resting value');
    }
    if (initialLimit?.max !== undefined) {
      if (initialLimit.max > (limits?.max ?? max)) fail('initialLimit.max is above the limit');
      if (initialLimit.max < ceilingFloor(capability)) fail('initialLimit.max is below the safe or resting value');
    }
  } else if (limits?.max !== undefined || initialLimit?.max !== undefined) {
    fail('limits.max and initialLimit.max only apply to numbers');
  }
  if (capability.kind !== 'level' && (limits?.maxRise ?? initialLimit?.maxRise) !== undefined) {
    fail('limits.maxRise and initialLimit.maxRise only apply to a level');
  }
  if ((initialLimit?.maxRise ?? 0) > (limits?.maxRise ?? Infinity)) fail('initialLimit.maxRise is above the limit');
  if (limits?.maxActiveMs && safeValue === null && capability.kind !== 'action') {
    fail('limits.maxActiveMs needs a safeValue to return to');
  }

  if (capability.kind === 'choice') {
    const { options } = capability;
    requireUnique(options.map(({ value }) => value), 'option');
    if (capability.safeValue !== null && !hasOption(options, capability.safeValue)) fail('safeValue is not an option');
  }
  if ('duration' in capability && capability.duration) {
    const { duration } = capability;
    if (duration.min > duration.default || duration.default > duration.max) {
      fail('duration must have min <= default <= max');
    }
  }
  if (capability.kind === 'action' && limits?.maxActiveMs) {
    // The server cannot cut an action short: only the duration it sends is bounded.
    if (!capability.duration) fail('limits.maxActiveMs needs a duration');
    else if (capability.duration.max > limits.maxActiveMs) fail('duration.max is above limits.maxActiveMs');
  }
  if (when) {
    const other = all.find((candidate) => candidate.key === when.capability);
    if (other?.kind !== 'choice') fail(`when.capability "${when.capability}" is not a choice of this device`);
    else if (!when.in.every((value) => hasOption(other.options, value))) fail('when.in has an unknown option');
  }

  if ('pattern' in capability && capability.pattern) {
    const { stepMs, pointsPerFrame, with: companions = [] } = capability.pattern;
    if (stepMs * pointsPerFrame < MIN_FRAME_MS) fail(`a frame of its pattern must last at least ${MIN_FRAME_MS} ms`);
    for (const companion of companions) {
      const other = all.find((candidate) => candidate.key === companion);
      if (!other || other === capability || !isNumeric(other)) {
        fail(`pattern.with "${companion}" is not another number of this device`);
      }
      if (other?.isPersonOnly) fail(`pattern.with "${companion}" is for a person only`);
    }
  }
  if (capability.isStopOptional) {
    if (capability.role !== 'lock') fail('isStopOptional is only for a lock');
    if (safeValue === null) fail('isStopOptional needs a safeValue');
  }
  if (capability.isPersonOnly) {
    // The server sends safe values by itself, and plays patterns.
    if (safeValue !== null) fail('isPersonOnly needs a null safeValue');
    if (capability.isAdjustable) fail('isPersonOnly does not go with isAdjustable');
    if ('pattern' in capability && capability.pattern) fail('isPersonOnly does not go with a pattern');
  }

  // Someone may make an adjustable one sensitive later.
  if (isSensitive(capability.sensitivity) || capability.isAdjustable) {
    if (!limits) return fail(`limits are mandatory with the sensitivity ${capability.sensitivity}`);
    if (isNumeric(capability) && limits.max === undefined) fail('limits.max is mandatory with this sensitivity');
    if (!isNumeric(capability) && limits.maxActiveMs === undefined) {
      fail('limits.maxActiveMs is mandatory with this sensitivity (null when no limit is needed)');
    }
    if (!capability.linkLoss) fail('linkLoss is mandatory with this sensitivity');
  }
}

function hasOption(options: readonly Option[], value: string): boolean {
  return options.some((option) => option.value === value);
}

function requireUnique(values: readonly string[], what: string): void {
  const duplicate = values.find((value, index) => values.indexOf(value) !== index);
  if (duplicate !== undefined) throw new Error(`Duplicate ${what} "${duplicate}"`);
}
