import type { Restrictions, UpdateUserRequest } from '@nexumplus/core/api-types';

export type Sensitivity = NonNullable<Restrictions['maxSensitivity']>;

/** How far an account or an access token may go, as the server gives it. */
export interface Grant {
  restrictions: Restrictions;
  expiresAt: string | null;
}
export type GrantChanges = Pick<UpdateUserRequest, 'restrictions' | 'expiresAt'>;

type Ceiling = Restrictions['ceilings'][number];

export interface CeilingDraft {
  id: number;
  device: string;
  capability: string;
  /** As typed. */
  max: string;
  /** What it was when the form was opened. Absent for one being added. */
  given?: Ceiling;
}

/** The section "Access" of a form, as it is being filled. */
export interface GrantForm {
  scope: 'all' | 'chosen';
  devices: string[];
  maxSensitivity: Sensitivity | null;
  ceilings: CeilingDraft[];
  expires: boolean;
  /** Local time, as a `datetime-local` field gives it. */
  expiresAt: string;
}

let lastId = 0;

export function toGrantForm({ restrictions, expiresAt }: Grant): GrantForm {
  const { devices, maxSensitivity, ceilings } = restrictions;
  return {
    scope: devices === null ? 'all' : 'chosen',
    devices: [...(devices ?? [])],
    maxSensitivity,
    ceilings: ceilings.map((given) => ({
      ...newCeiling(),
      device: given.device,
      capability: given.capability,
      max: String(given.max),
      given,
    })),
    expires: expiresAt !== null,
    expiresAt: expiresAt === null ? '' : toLocalTime(expiresAt),
  };
}

export function newCeiling(): CeilingDraft {
  return { id: (lastId += 1), device: '', capability: '', max: '' };
}

/**
 * What to ask the server for: only the fields that differ from `before`, because an absent one stays as it
 * is, and a field that is there replaces the whole of it.
 */
export function toGrantChanges(form: GrantForm, before: Grant): GrantChanges {
  const { devices, maxSensitivity, ceilings } = before.restrictions;
  const wanted = form.scope === 'all' ? null : form.devices;
  const list = form.ceilings.map(toCeiling);
  const restrictions: GrantChanges['restrictions'] = {
    ...(!isSameSet(wanted, devices) && { devices: wanted }),
    ...(form.maxSensitivity !== maxSensitivity && { maxSensitivity: form.maxSensitivity }),
    ...(!isSameSet(list.map(keyOf), ceilings.map(keyOf)) && { ceilings: list }),
  };
  // The field has no seconds: compared as it was shown, or opening the form would change the time.
  const shown = before.expiresAt === null ? '' : toLocalTime(before.expiresAt);
  const expiry = form.expires ? form.expiresAt : '';
  return {
    ...(Object.keys(restrictions).length > 0 && { restrictions }),
    ...(expiry !== shown && { expiresAt: expiry === '' ? null : new Date(expiry).toISOString() }),
  };
}

/** A ceiling nobody touched goes back as it came, `dormant` included: the server only takes that one as it is. */
function toCeiling({ device, capability, max, given }: CeilingDraft) {
  return given && Number(max) === given.max ? given : { device, capability, max: Number(max) };
}

const keyOf = ({ device, capability, max }: Pick<Ceiling, 'device' | 'capability' | 'max'>) =>
  `${device} ${capability} ${max}`;

function isSameSet(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((item) => b.includes(item));
}

/** `2026-12-28T14:30`, in the time zone of the browser. */
export function toLocalTime(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number, length = 2) => String(value).padStart(length, '0');
  const day = [pad(date.getFullYear(), 4), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
  return `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export type GrantField = 'devices' | 'ceilings' | 'expiry';

/** Which part of the section a refusal of the server is about. */
export function grantFieldOf(
  code: string | undefined,
  { restrictions }: GrantChanges,
  isKnownDevice: (id: string) => boolean,
): GrantField | undefined {
  switch (code) {
    case 'expiry_in_past':
      return 'expiry';
    case 'unknown_device':
      // The code is the same for both, and the server does not say which one it was.
      return restrictions?.devices?.every(isKnownDevice) ?? true ? 'ceilings' : 'devices';
    case 'unknown_capability':
    case 'not_limitable':
    case 'limit_out_of_range':
      return 'ceilings';
    default:
      return undefined;
  }
}

const SENSITIVITIES: readonly Sensitivity[] = ['none', 'low', 'high', 'critical'];

/** What can be chosen by someone who is limited to `held` themselves. The highest one is no restriction. */
export function sensitivityChoices(held: Sensitivity | null, current: Sensitivity | null): (Sensitivity | null)[] {
  const isHeld = (choice: Sensitivity | null) =>
    held === null || (choice !== null && SENSITIVITIES.indexOf(choice) <= SENSITIVITIES.indexOf(held));
  return ([null, 'critical', 'high', 'low', 'none'] as const).filter(
    // "Critical" says the same as none at all: only shown to whoever has it.
    (choice) => choice === current || (isHeld(choice) && (choice !== 'critical' || held === 'critical')),
  );
}
