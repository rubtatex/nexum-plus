import { ApiError } from '../api/errors.ts';
import type { OwnCeiling, Storage } from '../storage/storage.ts';
import { adjustDescriptor, parseDescriptor } from './descriptor.ts';
import { ceilingFloor, isNumeric, limitInForce } from './values.ts';

/**
 * Checks the ceiling of an account or a token against what is known of its device, even one whose
 * integration is disabled. Like a limit, it leaves a value to rest at and never exceeds the one in force.
 */
export function requireOwnCeiling({ devices }: Storage, { device, capability: key, max }: Omit<OwnCeiling, 'dormant'>): void {
  const record = devices.get(device);
  if (!record) throw new ApiError(400, 'unknown_device', `No such device: ${device}`);
  const adjustments = new Map(devices.listAdjustments(device).map((adjustment) => [adjustment.capability, adjustment]));
  const { capabilities } = adjustDescriptor(parseDescriptor(record.descriptor), adjustments);
  const capability = capabilities.find((candidate) => candidate.key === key);
  if (!capability) throw new ApiError(400, 'unknown_capability', `"${device}" has no capability "${key}"`);
  if (!isNumeric(capability)) throw new ApiError(400, 'not_limitable', 'Only numbers can be limited');
  const lowest = ceilingFloor(capability);
  const highest = limitInForce(capability, devices.listLimits(device).find((limit) => limit.capability === key)?.max);
  if (max < lowest || max > highest) {
    throw new ApiError(400, 'limit_out_of_range', `The ceiling of "${key}" goes from ${lowest} to ${highest}`);
  }
}
