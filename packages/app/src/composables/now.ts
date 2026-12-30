import { ref, watch, type Ref } from 'vue';
import { serverClock } from '../api/server-clock.ts';

/** What time it is for the server, kept up to date while someone needs it. */
export function useNow(isNeeded: () => boolean): Readonly<Ref<number>> {
  const now = ref(serverClock.now());
  watch(
    isNeeded,
    (needed, _before, onCleanup) => {
      now.value = serverClock.now();
      if (!needed) return;
      const timer = setInterval(() => (now.value = serverClock.now()), 250);
      onCleanup(() => clearInterval(timer));
    },
    { immediate: true },
  );
  return now;
}
