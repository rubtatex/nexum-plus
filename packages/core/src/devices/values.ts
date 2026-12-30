import type {
  Capability,
  CapabilityValue,
  LevelCapability,
  NumberCapability,
  PositionCapability,
} from '@nexumplus/sdk';
import { ApiError } from '../api/errors.ts';

export type NumericCapability = LevelCapability | PositionCapability | NumberCapability;

export function isNumeric(capability: Capability): capability is NumericCapability {
  return capability.kind === 'level' || capability.kind === 'position' || capability.kind === 'number';
}

/** Where intensity starts: 0 when the range has it, otherwise its nearest end. */
export function restOf({ min, max }: NumericCapability): number {
  return Math.min(Math.max(0, min), max);
}

/** The lowest ceiling that still leaves the capability a value it can rest at. */
export function ceilingFloor(capability: NumericCapability): number {
  const rest = restOf(capability);
  const { safeValue } = capability;
  if (safeValue === null) return rest;
  return Math.max(rest, capability.min < 0 ? Math.abs(safeValue) : safeValue);
}

/** The highest value anyone may ask for: what is declared, or less when a user chose so. */
export function limitInForce({ max, limits }: NumericCapability, chosen: number | null | undefined): number {
  return Math.min(max, limits?.max ?? Infinity, chosen ?? Infinity);
}

/** Checks a value sent by a client against what the capability declares. */
export function requireValue(capability: Capability, value: CapabilityValue): CapabilityValue {
  switch (capability.kind) {
    case 'level':
    case 'position':
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) throw wrongType(capability, 'a number');
      if (value < capability.min || value > capability.max) {
        throw new ApiError(
          400,
          'value_out_of_range',
          `"${capability.key}" goes from ${capability.min} to ${capability.max}`,
        );
      }
      return snap(capability, value);
    case 'toggle':
      if (typeof value !== 'boolean') throw wrongType(capability, 'true or false');
      return value;
    case 'choice':
      if (typeof value !== 'string') throw wrongType(capability, 'one of its options');
      if (!capability.options.some((option) => option.value === value)) {
        throw new ApiError(400, 'value_out_of_range', `"${capability.key}" has no such option`);
      }
      return value;
    case 'text':
      if (typeof value !== 'string') throw wrongType(capability, 'text');
      if (value.length > capability.maxLength) {
        throw new ApiError(400, 'value_out_of_range', `"${capability.key}" holds ${capability.maxLength} characters`);
      }
      return value;
    case 'action':
      if (value !== null) throw wrongType(capability, 'no value');
      return null;
  }
}

/** The duration to send, or undefined when the capability has none. */
export function requireDuration(capability: Capability, durationMs: number | undefined): number | undefined {
  const range = 'duration' in capability ? capability.duration : undefined;
  if (!range) {
    if (durationMs === undefined) return undefined;
    throw new ApiError(400, 'invalid_value', `"${capability.key}" takes no duration`);
  }
  if (durationMs === undefined) return range.default;
  if (durationMs < range.min || durationMs > range.max) {
    throw new ApiError(400, 'value_out_of_range', `The duration goes from ${range.min} to ${range.max} ms`);
  }
  return durationMs;
}

function wrongType({ key, kind }: Capability, expected: string): ApiError {
  return new ApiError(400, 'invalid_value', `"${key}" is a ${kind}: it takes ${expected}`);
}

/** Lowers a value to the ceiling. When the range is signed, the ceiling holds in both directions. */
export function applyCeiling(capability: NumericCapability, value: number, ceiling: number): number {
  if (value > ceiling) return snap(capability, ceiling, 'towards rest');
  if (capability.min < 0 && value < -ceiling) return snap(capability, -ceiling, 'towards rest');
  return value;
}

/** What `value` becomes when intensity may only grow by `rise`. Lowering it is never delayed. */
export function riseTowards(
  capability: NumericCapability,
  from: number,
  target: number,
  rise: number,
): number {
  const rest = restOf(capability);
  const wanted = target - rest;
  // Changing direction goes through rest first.
  const before = Math.sign(from - rest) === Math.sign(wanted) ? Math.abs(from - rest) : 0;
  return rest + Math.sign(wanted) * Math.min(Math.abs(wanted), before + rise);
}

/** Brings a value onto a step of the range. */
export function snap(
  capability: NumericCapability,
  value: number,
  direction: 'nearest' | 'towards rest' = 'nearest',
): number {
  const { min, max, step } = capability;
  if (value === max) return max;
  // Without the tolerance, 0.3 / 0.1 would count as 2 steps.
  const steps = (value - min) / step;
  const nearest = Math.round(steps);
  let count = nearest;
  if (direction === 'towards rest' && Math.abs(steps - nearest) > 1e-9) {
    count = value >= restOf(capability) ? Math.floor(steps) : Math.ceil(steps);
  }
  const snapped = Number((min + count * step).toPrecision(12));
  return Math.min(Math.max(snapped, min), max);
}
