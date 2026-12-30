import type { Automation } from '@nexumplus/core/api-types';
import { defineStore } from 'pinia';
import { computed, onScopeDispose, shallowRef, watch } from 'vue';
import { ApiError } from '../api/client.ts';
import { readAutomations, type AutomationInfo } from '../automations/list.ts';
import { useLiveStore } from './live.ts';
import { useSessionStore } from './session.ts';

const TOPIC = 'automations';

/** What one of them is doing. */
export const automationTopic = (id: string): string => `automation/${id}`;

/**
 * Which automations there are and how they are, from the topic `automations`, and what the API adds: whose they are,
 * what they drive. Both only while someone follows them.
 */
export const useAutomationsStore = defineStore('automations', () => {
  const session = useSessionStore();
  const live = useLiveStore();
  const error = shallowRef<ApiError>();
  const read = shallowRef<ReadonlyMap<string, Automation>>(new Map());

  const state = computed(() => live.topics.get(TOPIC));
  /** Undefined until the server said which ones there are. */
  const list = computed<AutomationInfo[] | undefined>(() => state.value && readAutomations(state.value));
  const infoOf = (id: string): AutomationInfo | undefined => list.value?.find((other) => other.id === id);
  const nameOf = (id: string): string => infoOf(id)?.name ?? read.value.get(id)?.name ?? id;

  const mayManage = computed(() => session.can('automations.manage') && session.can('devices.view'));

  let requests = 0;
  async function load(): Promise<void> {
    const request = (requests += 1);
    try {
      const automations = await session.api.automations.list();
      if (request !== requests) return;
      error.value = undefined;
      read.value = new Map(automations.map((automation) => [automation.id, automation]));
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught;
      if (request === requests) error.value = caught;
    }
  }

  /** The answer of a change. */
  function accept(automation: Automation): void {
    read.value = new Map([...read.value, [automation.id, automation]]);
  }

  // What the topic says is enough to know when the rest may have changed.
  const marks = computed(() =>
    list.value?.map(({ id, enabled, revision, startRefusal }) => [id, enabled, revision, startRefusal].join(' ')).join('\n'),
  );
  watch([marks, () => live.connected, () => session.permissions], ([known, connected]) => {
    if (known !== undefined && connected) void load();
  });
  watch(
    () => session.can('devices.view'),
    (allowed) => {
      if (!allowed) read.value = new Map();
    },
  );

  const follow = () => live.subscribe(TOPIC);

  return { list, read, error, infoOf, nameOf, mayManage, load, accept, follow };
});

/** Keeps the store up to date for as long as the calling component lives. */
export function useAutomations() {
  const automations = useAutomationsStore();
  onScopeDispose(automations.follow());
  return automations;
}
