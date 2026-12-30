import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { isEditing } from '../update/editing.ts';
import { page } from '../update/page.ts';
import { useLiveStore } from './live.ts';
import { useRestartStore } from './restart.ts';

/**
 * Notices that the server has another version than this page, and loads the page again: at once when nothing would be lost,
 * otherwise when the user asks or goes to another page.
 */
export const usePageStore = defineStore('page', () => {
  const live = useLiveStore();
  const restart = useRestartStore();

  const isOutdated = ref(false);
  let own: string | undefined;

  function leave(): void {
    isOutdated.value = true;
    if (!restart.current && !isEditing()) page.reload();
  }

  watch(
    () => live.server?.version,
    (version) => {
      if (version === undefined) return;
      own ??= version;
      if (version !== own) leave();
      // The former version came back before the page was loaded again.
      else isOutdated.value = false;
    },
    { immediate: true },
  );

  let checking: Promise<void> | undefined;
  let destination: string | undefined;

  /** A file of the interface could not be loaded, on the way to a page if one is given. */
  function noteMissingFile(path?: string): Promise<void> {
    destination = path ?? destination;
    checking ??= check().finally(() => {
      checking = undefined;
      destination = undefined;
    });
    return checking;
  }

  async function check(): Promise<void> {
    if (!(await page.isReplaced())) return;
    if (destination === undefined || restart.current) return leave();
    isOutdated.value = true;
    page.open(destination);
  }

  return { isOutdated, noteMissingFile, open: page.open, reload: page.reload };
});
