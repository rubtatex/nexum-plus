import { watch } from 'vue';

let warnings = 0;
let isGranted = false;

/** Has the browser ask before the page is closed or reloaded. */
export function useUnloadWarning(isNeeded: () => boolean): void {
  watch(
    isNeeded,
    (needed, _before, onCleanup) => {
      if (!needed) return;
      const warn = (event: BeforeUnloadEvent) => {
        if (!isGranted) event.preventDefault();
      };
      warnings += 1;
      addEventListener('beforeunload', warn);
      onCleanup(() => {
        warnings -= 1;
        removeEventListener('beforeunload', warn);
      });
    },
    { immediate: true },
  );
}

export const hasUnloadWarning = (): boolean => warnings > 0;

/** The user was already asked. */
export function grantUnload(): void {
  isGranted = true;
}
