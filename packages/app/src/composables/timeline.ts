import { computed, type ComputedRef } from 'vue';
import { readTimeline, type Timeline } from '../automations/timeline.ts';
import { automationTopic } from '../stores/automations.ts';
import { useLiveStore } from '../stores/live.ts';

/** What an automation does, once its topic is followed. Undefined until then. */
export function useTimeline(id: () => string): ComputedRef<Timeline | undefined> {
  const live = useLiveStore();
  return computed(() => {
    const state = live.topics.get(automationTopic(id()));
    return state && readTimeline(state);
  });
}
