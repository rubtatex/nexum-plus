import type { Device, TopicState } from '@nexumplus/core/api-types';
import type { CardAccess, CardContext } from '@nexumplus/sdk/card';
import { computed, type ComputedRef } from 'vue';
import type { CapabilityAccess } from '../devices/access.ts';
import { share } from './share.ts';

export interface CardContextSource {
  /** In the chosen language. */
  device: () => Device | undefined;
  state: () => TopicState | undefined;
  accessTo: (capability: string) => CapabilityAccess | undefined;
  config: () => CardContext['config'] | undefined;
  language: () => string;
  /** The same function as long as it says the same things. */
  translate: () => CardContext['translate'];
  send: CardContext['send'];
}

const UNKNOWN: CardAccess = { refusal: 'forbidden', max: null, maxFrom: null };

/**
 * What a custom card is given: a new object when something in it changed, in which the rest is the same as
 * before. Undefined until everything is known. Only copies, so that a card cannot change what the page uses.
 */
export function useCardContext(source: CardContextSource): ComputedRef<CardContext | undefined> {
  let last: CardContext | undefined;
  return computed(() => {
    const device = source.device();
    const state = source.state();
    if (!device || !state) return last;
    const { id, name, info, attributes, capabilities } = device;
    const access = capabilities.map(({ key }) => [key, source.accessTo(key)] as const);
    if (!last && access.some(([, known]) => known === undefined)) return undefined;

    const next: CardContext = {
      device: share(last?.device, { id, name: String(state.name ?? name), info, attributes, capabilities }),
      state: share(last?.state, state),
      access: share(last?.access, Object.fromEntries(access.map(([key, known]) => [key, known ?? UNKNOWN]))),
      config: share(last?.config, source.config() ?? {}),
      language: source.language(),
      translate: source.translate(),
      send: source.send,
    };
    const isSame = last && (Object.keys(next) as (keyof CardContext)[]).every((part) => next[part] === last?.[part]);
    if (!isSame) last = next;
    return last;
  });
}
