import { onScopeDispose, readonly, ref, watch, type Ref } from 'vue';

/** Whether the page is in front. */
export function usePageVisible(): Readonly<Ref<boolean>> {
  const isVisible = ref(document.visibilityState !== 'hidden');
  const update = () => (isVisible.value = document.visibilityState !== 'hidden');
  document.addEventListener('visibilitychange', update);
  onScopeDispose(() => document.removeEventListener('visibilitychange', update));
  return readonly(isVisible);
}

/** Calls back each time an element enters or leaves the screen, from the first look at it. */
export function useOnScreen(element: () => HTMLElement | null | undefined, onChange: (isThere: boolean, entry: IntersectionObserverEntry) => void): void {
  watch(
    element,
    (found, _before, onCleanup) => {
      if (!found) return;
      const observer = new IntersectionObserver((entries) => {
        const entry = entries.at(-1);
        if (entry) onChange(entry.isIntersecting, entry);
      });
      observer.observe(found);
      onCleanup(() => observer.disconnect());
    },
    { immediate: true, flush: 'post' },
  );
}
