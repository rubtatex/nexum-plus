import type { Blocker } from '@nexumplus/core/api-types';
import { computed, ref, watch, type ComputedRef } from 'vue';
import { useAutomations } from '../stores/automations.ts';
import { useSafetyStore } from '../stores/safety.ts';

/** How long the server counts a device as driven after a command. */
const RECENT_MS = 10_000;

/**
 * What the server listed, without what is known to have ended since: automations that no longer run, everything but the locks kept
 * closed after a general stop, and a last command that is no longer recent. For the rest, only the server can tell: ask it again.
 */
export function useLiveBlockers(listed: () => readonly Blocker[]): ComputedRef<Blocker[]> {
  const automations = useAutomations();
  const safety = useSafetyStore();

  const areRecent = ref(true);
  watch(
    listed,
    (_blockers, _before, onCleanup) => {
      areRecent.value = true;
      const timer = setTimeout(() => (areRecent.value = false), RECENT_MS);
      onCleanup(() => clearTimeout(timer));
    },
    { immediate: true },
  );

  return computed(() =>
    listed().flatMap((blocker): Blocker[] => {
      if (blocker.kind === 'automation') return automations.list && !automations.infoOf(blocker.id)?.running ? [] : [blocker];
      if (safety.active && !safety.pending) {
        return safety.kept.some(({ device }) => device === blocker.id) ? [{ ...blocker, reasons: ['kept_lock'] }] : [];
      }
      const reasons = blocker.reasons.filter((reason) => reason !== 'recent_command' || areRecent.value);
      return reasons.length > 0 ? [{ ...blocker, reasons }] : [];
    }),
  );
}
