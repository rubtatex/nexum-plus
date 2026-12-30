import type { TopicState } from '@nexumplus/core/api-types';

/** What the topic `dashboards` says of one of them. */
export interface DashboardInfo {
  id: string;
  /** Null until someone names it. */
  name: string | null;
  icon: string | null;
  /** Null: everyone. */
  roles: string[] | null;
  automatic: boolean;
  revision: string;
}

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** The dashboards shown to the caller, in order. */
export function readDashboards(state: TopicState): DashboardInfo[] {
  const order = (id: string) => Number(state[`${id}.order`] ?? 0);
  return Object.keys(state)
    .filter((key) => key.endsWith('.revision'))
    .map((key) => key.slice(0, -'.revision'.length))
    .sort((a, b) => order(a) - order(b))
    .map((id) => ({
      id,
      name: text(state[`${id}.name`]),
      icon: text(state[`${id}.icon`]),
      roles: text(state[`${id}.roles`])?.split(' ').filter(Boolean) ?? null,
      automatic: state[`${id}.automatic`] === true,
      revision: String(state[`${id}.revision`]),
    }));
}

/** A choice between several, only. */
export const needsSelector = (dashboards: readonly unknown[]): boolean => dashboards.length > 1;

export interface Selection {
  /** The one its address names, or undefined at the address of Home. */
  asked: string | undefined;
  /** The one on screen. */
  shown: string | undefined;
  /** The one the account opens on. */
  opens: string | null;
  isVisible: (id: string) => boolean;
}

/**
 * Which dashboard to show. At the address of Home, the one on screen stays as long as it can: choosing another
 * to open on, or another order, must not change what is under a finger.
 */
export function selectDashboard({ asked, shown, opens, isVisible }: Selection): { id: string | undefined; isGone: boolean } {
  if (asked !== undefined && isVisible(asked)) return { id: asked, isGone: false };
  const isKept = asked === undefined && shown !== undefined && isVisible(shown);
  return { id: isKept ? shown : (opens ?? undefined), isGone: asked !== undefined };
}

/** Who sees a dashboard, besides those who may edit it, who see them all. */
export type Audience = 'everyone' | 'roles' | 'editors';

export function audienceOf(roles: readonly string[] | null): Audience {
  if (roles === null) return 'everyone';
  return roles.length > 0 ? 'roles' : 'editors';
}

export function toRoles(audience: Audience, chosen: readonly string[]): string[] | null {
  if (audience === 'everyone') return null;
  return audience === 'roles' ? [...chosen] : [];
}
