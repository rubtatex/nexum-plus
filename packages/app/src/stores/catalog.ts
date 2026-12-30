import type { StoreState } from '@nexumplus/core/api-types';
import { defineStore } from 'pinia';
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { ApiError } from '../api/client.ts';
import { readDownload, readStatus, splitCatalog, statusOf, versionsMark } from '../integrations/catalog.ts';
import { useLiveStore } from './live.ts';
import { useSessionStore } from './session.ts';
import { useTranslationsStore } from './translations.ts';

const TOPIC = 'store';

/**
 * Every integration, those the store can install included. The topic `store` is followed by whoever may manage them,
 * for the count of updates in the navigation; the list is only read while a page shows it, because reading it
 * makes the server ask GitHub for news.
 */
export const useCatalogStore = defineStore('catalog', () => {
  const session = useSessionStore();
  const live = useLiveStore();
  const translations = useTranslationsStore();
  const read = shallowRef<StoreState>();
  const error = shallowRef<ApiError>();

  watch(
    () => session.can('integrations.manage'),
    (allowed, _before, onCleanup) => {
      if (allowed) onCleanup(live.subscribe(TOPIC));
      else read.value = undefined;
    },
    { immediate: true, flush: 'sync' },
  );

  const state = computed(() => live.topics.get(TOPIC));
  const updates = computed(() => Number(state.value?.updates ?? 0));
  const status = computed(() => readStatus(state.value) ?? (read.value && statusOf(read.value)));
  const download = computed(() => readDownload(state.value));
  /** An integration is being downloaded, installed or removed: the server does not change its own version meanwhile. */
  const isWorking = computed(
    () => download.value !== undefined || Object.entries(state.value ?? {}).some(([key, value]) => key.endsWith('.operation') && value !== null),
  );
  /** What its page needs to read again when it changes. */
  const revision = computed(() => state.value?.revision);

  /** Named and described in the chosen language. */
  const integrations = computed(
    () =>
      read.value?.integrations.map((integration) => {
        const { id, name, description } = integration;
        const translator = translations.of(id);
        return { ...integration, name: translator.text(name), description: description && translator.text(description) };
      }) ?? [],
  );
  const catalog = computed(() => splitCatalog(integrations.value));

  const mayInstall = computed(() => session.can('integrations.install') && session.can('integrations.manage'));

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
        accept(await session.api.store.read());
      } catch (caught) {
        if (!(caught instanceof ApiError)) throw caught;
        error.value = caught;
      }
    }
  }

  function accept(answer: StoreState): void {
    // It may arrive after the right was lost.
    if (!session.can('integrations.manage')) return;
    read.value = answer;
    error.value = undefined;
  }

  const readers = ref(0);
  watch([revision, () => live.connected, readers], ([, connected, count], [, , before]) => {
    if (count > 0 && (connected || count > before)) void load();
  });

  /** Keeps the list up to date until the returned function is called. */
  function follow(): () => void {
    readers.value += 1;
    return () => (readers.value -= 1);
  }

  // Another version may say other things.
  watch(
    () => versionsMark(state.value),
    (versions, before) => {
      if (versions !== undefined && before !== undefined) translations.reload();
    },
  );

  const check = async () => accept(await session.api.store.check());
  const setAutomatic = async (automaticCheck: boolean) => accept(await session.api.store.updateSettings({ automaticCheck }));
  async function goBack(id: string, version: string): Promise<void> {
    await session.api.store.goBack(id, { version });
    await load();
  }
  const remove = async (id: string, entries: 'keep' | 'forget') => accept(await session.api.store.remove(id, entries));

  return {
    updates,
    status,
    download,
    isWorking,
    revision,
    catalog,
    error,
    mayInstall,
    load,
    follow,
    check,
    setAutomatic,
    goBack,
    remove,
  };
});

/** Keeps the list up to date for as long as the calling component lives. */
export function useCatalog() {
  const catalog = useCatalogStore();
  onScopeDispose(catalog.follow());
  return catalog;
}
