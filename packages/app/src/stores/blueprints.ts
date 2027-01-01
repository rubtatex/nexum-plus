import type { Blueprint } from '@nexumplus/core/api-types';
import { defineStore } from 'pinia';
import { shallowRef, watch } from 'vue';
import { ApiError } from '../api/client.ts';
import { useAutomationsStore } from './automations.ts';
import { useLiveStore } from './live.ts';
import { useSessionStore } from './session.ts';

/** The blueprints there are. Nothing tells of their changes: a page that needs them reads them. */
export const useBlueprintsStore = defineStore('blueprints', () => {
  const session = useSessionStore();
  /** Undefined until they were read. */
  const list = shallowRef<readonly Blueprint[]>();
  const error = shallowRef<ApiError>();

  const infoOf = (id: string): Blueprint | undefined => list.value?.find((other) => other.id === id);
  const nameOf = (id: string): string => infoOf(id)?.name ?? id;

  let requests = 0;
  async function load(): Promise<void> {
    const request = (requests += 1);
    try {
      const blueprints = await session.api.blueprints.list();
      if (request !== requests) return;
      list.value = blueprints;
      error.value = undefined;
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught;
      if (request === requests) error.value = caught;
    }
  }

  watch(
    () => session.can('automations.manage') && session.can('devices.view'),
    (allowed) => {
      if (!allowed) list.value = undefined;
    },
  );

  return { list, error, infoOf, nameOf, load };
});

/** Reads them when the calling component comes, and after a reconnection. Only for whoever may change automations. */
export function useBlueprints() {
  const blueprints = useBlueprintsStore();
  const live = useLiveStore();
  const automations = useAutomationsStore();
  watch(
    [() => automations.mayManage, () => live.connected],
    ([allowed, connected]) => {
      if (allowed && (connected || blueprints.list === undefined)) void blueprints.load();
    },
    { immediate: true },
  );
  return blueprints;
}
