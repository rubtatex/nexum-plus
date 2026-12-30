import type { Entry, Integration } from '@nexumplus/core/api-types';
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { useSessionStore } from './session.ts';
import { useTranslationsStore } from './translations.ts';

/** Integrations and their entries. There is no topic for them: read again after each change. */
export const useIntegrationsStore = defineStore('integrations', () => {
  const session = useSessionStore();
  const translations = useTranslationsStore();
  const read = ref<Integration[]>([]);
  /** Named and described in the chosen language. */
  const integrations = computed(() =>
    read.value.map((integration): Integration => {
      const { id, name, description } = integration;
      const translator = translations.of(id);
      return {
        ...integration,
        name: translator.text(name),
        description: description && translator.text(description),
      };
    }),
  );
  const entries = ref<Entry[]>([]);

  watch(
    () => session.can('integrations.manage'),
    (allowed) => {
      if (allowed) return;
      read.value = [];
      entries.value = [];
    },
  );

  let loading: Promise<void> | undefined;
  let isOutdated = false;

  /** Asked while it is already reading, it reads once more: what is on its way may be too old. */
  function load(): Promise<void> {
    isOutdated = true;
    loading ??= readAll().finally(() => (loading = undefined));
    return loading;
  }

  async function readAll(): Promise<void> {
    while (isOutdated) {
      isOutdated = false;
      const [newIntegrations, newEntries] = await Promise.all([
        session.api.integrations.list(),
        session.api.entries.list(),
      ]);
      read.value = newIntegrations;
      entries.value = newEntries;
    }
  }

  async function setEnabled(id: string, enabled: boolean): Promise<void> {
    await session.api.integrations.setEnabled(id, enabled);
    await load();
  }

  async function reloadEntry(id: string): Promise<void> {
    await session.api.entries.reload(id);
    await load();
  }

  async function removeEntry(id: string): Promise<void> {
    await session.api.entries.delete(id);
    await load();
  }

  /** The id when the account may not list integrations. */
  const nameOf = (id: string): string => integrations.value.find((other) => other.id === id)?.name ?? id;

  return { integrations, entries, load, setEnabled, reloadEntry, removeEntry, nameOf };
});
