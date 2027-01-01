import type { Setup, UpdateSetupRequest } from '@nexumplus/core/api-types';
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { useSessionStore } from './session.ts';

/**
 * The guided setup that follows the creation of the administrator. It belongs to the installation:
 * only the first account, the one that started it, is asked to finish it.
 */
export const useSetupStore = defineStore('setup', () => {
  const session = useSessionStore();
  const setup = ref<Setup>();
  const isFirstAccount = ref(false);

  watch(
    () => session.user?.id,
    () => {
      setup.value = undefined;
      isFirstAccount.value = false;
    },
    { flush: 'sync' },
  );

  const isUnfinished = computed(() => isFirstAccount.value && setup.value?.finished === false);

  async function load(): Promise<void> {
    if (!session.can('system.manage')) return;
    const state = await session.api.setup.read();
    if (!state.finished && session.can('users.manage')) {
      const users = await session.api.users.list();
      const [first] = users.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
      isFirstAccount.value = first !== undefined && first.id === session.user?.id;
    }
    setup.value = state;
  }

  async function update(changes: UpdateSetupRequest): Promise<void> {
    setup.value = await session.api.setup.update(changes);
  }

  /** Leaves what remains for later, for good. */
  async function skipAll(): Promise<void> {
    const pending = (['sound', 'settings', 'integrations'] as const).filter((step) => setup.value?.[step] === 'pending');
    await update(Object.fromEntries(pending.map((step) => [step, 'skipped'])));
  }

  return { setup, isUnfinished, load, update, skipAll };
});
