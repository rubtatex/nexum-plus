import type { Attribute, Capability, Device, Scalar, TopicState } from '@nexumplus/core/api-types';

export type NumericCapability = Extract<Capability, { kind: 'level' | 'position' | 'number' }>;

export function isNumeric(capability: Capability): capability is NumericCapability {
  return capability.kind === 'level' || capability.kind === 'position' || capability.kind === 'number';
}

/** Where intensity starts: 0 when the range has it, otherwise its nearest end. */
export function restOf({ min, max }: NumericCapability): number {
  return Math.min(Math.max(0, min), max);
}

/** The lowest and highest ceilings the server accepts from a user. */
export function ceilingRange(capability: NumericCapability): { min: number; max: number } {
  const { min, max, safeValue, limits } = capability;
  const rest = restOf(capability);
  const safe = safeValue === null ? rest : min < 0 ? Math.abs(safeValue) : safeValue;
  return { min: Math.max(rest, safe), max: limits?.max ?? max };
}

/** Brings a value onto a step of the range, within the limit in force. It holds in both directions. */
export function bound(capability: NumericCapability, value: number, limit: number): number {
  const { min, max, step } = capability;
  const lowest = min < 0 ? Math.max(min, -limit) : min;
  const highest = Math.min(max, limit);
  const wanted = Math.min(Math.max(value, lowest), highest);
  if (wanted === max) return max;
  // Without the tolerance, 0.3 / 0.1 would count as 2 steps.
  const steps = Number(((wanted - min) / step).toFixed(6));
  let count = Math.round(steps);
  // The nearest step may be just beyond the limit.
  if (min + count * step > highest) count = Math.floor(steps);
  if (min + count * step < lowest) count = Math.ceil(steps);
  return Math.min(Number((min + count * step).toPrecision(12)), max);
}

/** Decimals needed to tell two steps apart. */
export function decimalsOf({ step, min }: NumericCapability): number {
  const count = (value: number) => (String(value).split('.')[1] ?? '').length;
  return Math.min(Math.max(count(step), count(min)), 6);
}

/** Taking something critical away from its safe value is asked first; going back never is. */
export function needsConfirmation({ sensitivity, safeValue }: Capability, current: Scalar, next: Scalar): boolean {
  if (sensitivity !== 'critical') return false;
  if (safeValue === null) return true;
  return next !== safeValue && (current === null || current === safeValue);
}

/** Whether it has an effect at the moment, or is still away from its safe value. */
export function isRelevant({ key, when, safeValue }: Capability, state: TopicState | undefined): boolean {
  if (!when) return true;
  const mode = state?.[`capability.${when.capability}`] ?? null;
  if (mode === null || when.in.includes(String(mode))) return true;
  const value = state?.[`capability.${key}`] ?? null;
  return safeValue !== null && value !== null && value !== safeValue;
}

export interface CapabilityRow {
  /** Levels stand side by side, actions too; anything else has its own row. */
  layout: 'levels' | 'actions' | 'single';
  capabilities: Capability[];
}

export interface CapabilityGroup {
  /** Undefined for what belongs to no group. */
  name: string | undefined;
  rows: CapabilityRow[];
}

/** Lays capabilities out in the order of the integration, those of a group together. */
export function groupCapabilities(capabilities: readonly Capability[]): CapabilityGroup[] {
  const groups: CapabilityGroup[] = [];
  for (const capability of capabilities) {
    const { group: name, kind } = capability;
    let group = name === undefined ? groups.at(-1) : groups.find((other) => other.name === name);
    if (!group || group.name !== name) groups.push((group = { name, rows: [] }));

    const layout = kind === 'level' ? 'levels' : kind === 'action' ? 'actions' : 'single';
    const row = group.rows.at(-1);
    if (row && layout !== 'single' && row.layout === layout) row.capabilities.push(capability);
    else group.rows.push({ layout, capabilities: [capability] });
  }
  return groups;
}

export type DeviceShape = 'electric' | 'air' | 'lock' | 'devices';

/** Which icon stands for the device, from what it does. */
export function shapeOf({ capabilities }: Pick<Device, 'capabilities'>): DeviceShape {
  const has = (...roles: Capability['role'][]) => capabilities.some(({ role }) => roles.includes(role));
  if (has('estim_intensity', 'shock')) return 'electric';
  if (has('inflation', 'suction', 'fluid')) return 'air';
  if (has('lock')) return 'lock';
  return 'devices';
}

/** The charge of the device, which a card shows next to its name. */
export function batteryOf(attributes: readonly Attribute[]): Extract<Attribute, { kind: 'number' }> | undefined {
  return attributes.find((attribute) => attribute.role === 'battery' && attribute.kind === 'number') as
    | Extract<Attribute, { kind: 'number' }>
    | undefined;
}
