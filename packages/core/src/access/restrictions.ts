import { SENSITIVITIES, type Sensitivity } from '@nexumplus/sdk';
import type { OwnCeiling, Restrictions } from '../storage/storage.ts';
import type { Permission } from './permissions.ts';

/** Everything that says how far someone may go. */
export interface Rights {
  permissions: ReadonlySet<Permission>;
  restrictions: Restrictions;
  /** Null: never. */
  expiresAt: number | null;
}

export const UNRESTRICTED: Restrictions = { devices: null, maxSensitivity: null, ceilings: [] };

const rankOf = (sensitivity: Sensitivity | null) => SENSITIVITIES.indexOf(sensitivity ?? 'critical');

export function isDeviceGiven({ devices }: Restrictions, deviceId: string): boolean {
  return devices === null || devices.includes(deviceId);
}

export function isSensitivityGiven({ maxSensitivity }: Restrictions, sensitivity: Sensitivity): boolean {
  return rankOf(sensitivity) <= rankOf(maxSensitivity);
}

export function findCeiling({ ceilings }: Restrictions, device: string, capability: string): number | undefined {
  return ceilings.find((ceiling) => ceiling.device === device && ceiling.capability === capability)?.max;
}

/** What someone holds when both apply. */
export function intersect(a: Rights, b: Rights): Rights {
  return {
    permissions: new Set([...a.permissions].filter((permission) => b.permissions.has(permission))),
    restrictions: {
      devices: a.restrictions.devices?.filter((id) => isDeviceGiven(b.restrictions, id)) ?? b.restrictions.devices,
      maxSensitivity:
        rankOf(a.restrictions.maxSensitivity) < rankOf(b.restrictions.maxSensitivity)
          ? a.restrictions.maxSensitivity
          : b.restrictions.maxSensitivity,
      ceilings: lowestCeilings([...a.restrictions.ceilings, ...b.restrictions.ceilings]),
    },
    expiresAt: earliest(a.expiresAt, b.expiresAt),
  };
}

/** One ceiling per capability: the lowest given for it. */
export function lowestCeilings(ceilings: readonly OwnCeiling[]): OwnCeiling[] {
  const lowest = new Map<string, OwnCeiling>();
  for (const ceiling of ceilings) {
    const key = `${ceiling.device} ${ceiling.capability}`;
    if (ceiling.max < (lowest.get(key)?.max ?? Infinity)) lowest.set(key, ceiling);
  }
  return [...lowest.values()];
}

/**
 * Whether `target` goes no further than `holder` in anything. Nobody can grant what they do not hold. A dormant
 * ceiling of the holder counts: it would apply again to them, and not to who they let go without it.
 */
export function isWithin(target: Rights, holder: Rights): boolean {
  const { devices, ceilings } = holder.restrictions;
  return (
    [...target.permissions].every((permission) => holder.permissions.has(permission)) &&
    (devices === null ||
      (target.restrictions.devices !== null && target.restrictions.devices.every((id) => devices.includes(id)))) &&
    rankOf(target.restrictions.maxSensitivity) <= rankOf(holder.restrictions.maxSensitivity) &&
    ceilings.every(
      ({ device, capability, max }) =>
        !isDeviceGiven(target.restrictions, device) ||
        (findCeiling(target.restrictions, device, capability) ?? Infinity) <= max,
    ) &&
    (holder.expiresAt === null || (target.expiresAt !== null && target.expiresAt <= holder.expiresAt))
  );
}

function earliest(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return a ?? b;
  return Math.min(a, b);
}
