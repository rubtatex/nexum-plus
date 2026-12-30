import type { UpdateState } from '@nexumplus/core/api-types';
import { defineStore } from 'pinia';
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { ApiError } from '../api/client.ts';
import { answerMark, readStatus, statusOf } from '../update/status.ts';
import { useLiveStore } from './live.ts';
import { useSessionStore } from './session.ts';

const TOPIC = 'system/update';

/**
 * The version of the server, the later one, and what became of the last change. The topic is followed by whoever may update,
 * for the mark in the navigation and for the outcome; by the others while the page shows it.
 */
export const useUpdateStore = defineStore('update', () => {
  const session = useSessionStore();
  const live = useLiveStore();
  const read = shallowRef<UpdateState>();
  const error = shallowRef<ApiError>();

  const mayUpdate = computed(() => session.can('system.update') && session.can('system.view'));
  watch(
    mayUpdate,
    (allowed, _before, onCleanup) => {
      if (allowed) onCleanup(live.subscribe(TOPIC));
    },
    { immediate: true, flush: 'sync' },
  );
  watch(
    () => session.can('system.view'),
    (allowed) => {
      if (!allowed) read.value = undefined;
    },
  );

  const state = computed(() => live.topics.get(TOPIC));
  const status = computed(() => readStatus(state.value) ?? (read.value && statusOf(read.value)));
  /** For the navigation. */
  const count = computed(() => (mayUpdate.value && typeof state.value?.available === 'string' ? 1 : 0));
  /** A change of version is being prepared, made or confirmed: the server takes no other. */
  const isWorking = computed(() => status.value !== undefined && (status.value.step !== null || status.value.settling));

  const isOutcomeUnread = computed(() => mayUpdate.value && state.value?.['outcome.read'] === false);
  /** What became of the last change, until someone who may update has read it. */
  const outcome = computed(() => {
    const found = read.value?.outcome;
    return isOutcomeUnread.value && found && !found.read ? found : undefined;
  });

  let loading: Promise<void> | undefined;
  let isOutdated = false;

  /** Asked while it is already reading, it reads once more: what is on its way may be too old. Never throws. */
  function load(): Promise<void> {
    isOutdated = true;
    loading ??= readAll().finally(() => (loading = undefined));
    return loading;
  }

  async function readAll(): Promise<void> {
    while (isOutdated) {
      isOutdated = false;
      try {
        accept(await session.api.update.read());
      } catch (caught) {
        if (!(caught instanceof ApiError)) throw caught;
        error.value = caught;
      }
    }
  }

  function accept(answer: UpdateState): void {
    // It may arrive after the right was lost.
    if (!session.can('system.view')) return;
    read.value = answer;
    error.value = undefined;
  }

  const readers = ref(0);
  watch(
    [() => answerMark(state.value), () => live.connected, readers, isOutcomeUnread],
    ([, connected, number, isUnread], [, , before = 0]) => {
      const isShown = number > 0 && (connected || number > before);
      if (isShown || (isUnread && connected)) void load();
    },
    { immediate: true },
  );

  /** Keeps the answer up to date until the returned function is called. */
  function follow(): () => void {
    readers.value += 1;
    const unsubscribe = live.subscribe(TOPIC);
    return () => {
      readers.value -= 1;
      unsubscribe();
    };
  }

  const { update } = session.api;
  const check = async () => accept(await update.check());
  const setAutomatic = async (automaticCheck: boolean) => accept(await update.updateSettings({ automaticCheck }));
  const noteOutcomeRead = async () => accept(await update.noteOutcomeRead());

  return { read, error, status, count, mayUpdate, isWorking, outcome, load, follow, check, setAutomatic, noteOutcomeRead };
});

/** Keeps the store up to date for as long as the calling component lives. */
export function useUpdate() {
  const update = useUpdateStore();
  onScopeDispose(update.follow());
  return update;
}
