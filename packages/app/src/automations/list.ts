import type { Automation, TopicState } from '@nexumplus/core/api-types';

/** What the topic `automations` says of one of them. */
export type AutomationInfo = Pick<Automation, 'id' | 'name' | 'icon' | 'kind' | 'enabled' | 'running' | 'revision' | 'startRefusal' | 'startLabel'>;

/** In the order of the server. */
export function readAutomations(state: TopicState): AutomationInfo[] {
  const order = (id: string) => Number(state[`${id}.order`] ?? 0);
  return Object.keys(state)
    .filter((key) => key.endsWith('.revision'))
    .map((key) => key.slice(0, -'.revision'.length))
    .sort((a, b) => order(a) - order(b))
    .map((id) => {
      const icon = state[`${id}.icon`];
      const startLabel = state[`${id}.startLabel`];
      return {
        id,
        name: String(state[`${id}.name`] ?? id),
        icon: typeof icon === 'string' ? icon : null,
        kind: state[`${id}.kind`] === 'script' ? 'script' : 'rules',
        enabled: state[`${id}.enabled`] === true,
        running: state[`${id}.running`] === true,
        revision: String(state[`${id}.revision`]),
        startRefusal: (state[`${id}.startRefusal`] ?? null) as Automation['startRefusal'],
        startLabel: typeof startLabel === 'string' ? startLabel : null,
      };
    });
}

/** Giving a command back is for whoever may start it, whatever its state: the other refusals are about that state. */
export const mayGiveBack = ({ startRefusal }: Pick<Automation, 'startRefusal'>): boolean =>
  startRefusal !== 'forbidden' && startRefusal !== 'not_a_starter';

/** Who may start it by hand. */
export type Starters = 'everyone' | 'roles' | 'nobody';

export function startersOf(roles: readonly string[] | null): Starters {
  if (roles === null) return 'everyone';
  return roles.length > 0 ? 'roles' : 'nobody';
}
