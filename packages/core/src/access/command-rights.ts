import type { Capability } from '@nexumplus/sdk';
import { ApiError } from '../api/errors.ts';
import type { Device } from '../devices/device.ts';
import { ceilingFloor, isNumeric } from '../devices/values.ts';
import type { Auth } from './accounts.ts';
import type { CeilingSource, DriveRefusal, ProgramRefusal } from './refusals.ts';
import { findCeiling, isDeviceGiven, isSensitivityGiven } from './restrictions.ts';

export interface Target {
  auth: Auth;
  device: Device;
  capability: Capability;
}

const MESSAGES: Record<ProgramRefusal, string> = {
  forbidden: 'Needs the permission devices.control',
  device_not_allowed: 'This account or access token may not drive this device',
  sensitivity_too_high: 'This account or access token may not drive something that sensitive',
  person_only: 'Only a person may do this: no automation, pattern or assistant',
};

/**
 * Why this caller may not drive this capability of this device, or null when they may. The only place that
 * decides it, whatever the command comes from. `ceilingFor` then says how far they may go.
 */
export function refusalFor({ auth, device, capability }: Omit<Target, 'device'> & { device: { id: string } }): DriveRefusal | null {
  if (!auth.permissions.has('devices.control')) return 'forbidden';
  if (!isDeviceGiven(auth.restrictions, device.id)) return 'device_not_allowed';
  if (!isSensitivityGiven(auth.restrictions, capability.sensitivity)) return 'sensitivity_too_high';
  return null;
}

/**
 * The same for what acts by itself in the name of this caller: an automation, a pattern, whatever comes through the MCP
 * endpoint. Without a caller, only what holds whoever it is.
 */
export function programRefusalFor({ auth, device, capability }: { auth: Auth | undefined; device: { id: string }; capability: Capability }): ProgramRefusal | null {
  return (auth && refusalFor({ auth, device, capability })) ?? (capability.isPersonOnly ? 'person_only' : null);
}

export function requireDrivable(target: Target, isProgram: boolean): void {
  const refusal = isProgram ? programRefusalFor(target) : refusalFor(target);
  if (refusal) throw new ApiError(403, refusal, MESSAGES[refusal]);
}

/** The highest value this caller may ask for, and where it comes from. Undefined when it is not a number. */
export function ceilingFor({ auth, device, capability }: Target): { max: number; source: CeilingSource } | undefined {
  const max = device.maxOf(capability);
  if (max === undefined || !isNumeric(capability)) return undefined;
  let ceiling: { max: number; source: CeilingSource } = { max, source: 'device' };
  for (const { source, restrictions } of auth.grants) {
    const own = findCeiling(restrictions, device.id, capability.key);
    // Whoever may drive it can always bring it back to rest and to its safe value.
    const reachable = own === undefined ? Infinity : Math.max(own, ceilingFloor(capability));
    if (reachable < ceiling.max) ceiling = { max: reachable, source };
  }
  return ceiling;
}

/** For what is done to a device besides driving it: name, limits, adjustments, removal. */
export function requireConfigurable(auth: Auth, deviceIds: readonly string[]): void {
  const refused = deviceIds.find((id) => !isDeviceGiven(auth.restrictions, id));
  if (refused !== undefined) {
    throw new ApiError(403, 'device_not_allowed', `This account or access token may not change "${refused}"`);
  }
}

/**
 * Choosing a safe value or a sensitivity is not driving, but could stand in for it: a stop sends the first,
 * and lowering the second would lift the restriction.
 */
export function requireAdjustable({ auth, device, capability }: Target, safeValue: unknown): void {
  requireConfigurable(auth, [device.id]);
  if (!isSensitivityGiven(auth.restrictions, capability.sensitivity)) {
    throw new ApiError(403, 'sensitivity_too_high', MESSAGES.sensitivity_too_high);
  }
  const own = findCeiling(auth.restrictions, device.id, capability.key);
  if (own === undefined || !isNumeric(capability) || typeof safeValue !== 'number') return;
  if (ceilingFloor({ ...capability, safeValue }) > own) {
    throw new ApiError(403, 'exceeds_own_rights', `Your own ceiling is ${own}`);
  }
}
