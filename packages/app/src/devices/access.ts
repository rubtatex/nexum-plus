import type { Capability, Device, TopicState } from '@nexumplus/core/api-types';

/** What the caller may do with one capability, as the server says. Nothing here is worked out by the interface. */
export type CapabilityAccess = Omit<Device['access']['capabilities'][number], 'capability'>;
export type Refusal = NonNullable<CapabilityAccess['refusal']>;
export type CeilingSource = NonNullable<CapabilityAccess['maxFrom']>;

/** Reads the topic `access`. Undefined until the server said anything about this capability. */
export function readAccess(state: TopicState | undefined, device: string, capability: string): CapabilityAccess | undefined {
  const read = (name: string) => state?.[`${device}.${capability}.${name}`];
  const refusal = read('refusal');
  if (refusal === undefined) return undefined;
  const max = read('max');
  return {
    refusal: refusal as Refusal | null,
    max: typeof max === 'number' ? max : null,
    maxFrom: (read('maxFrom') ?? null) as CeilingSource | null,
  };
}

/** The refusal that all its capabilities share: it is then said once, of the device. */
export function commonRefusal(
  capabilities: readonly Capability[],
  accessTo: (capability: string) => CapabilityAccess | undefined,
): Refusal | undefined {
  const [first, ...others] = capabilities.map(({ key }) => accessTo(key)?.refusal ?? undefined);
  return others.every((refusal) => refusal === first) ? first : undefined;
}
