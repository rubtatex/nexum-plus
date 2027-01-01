import type { BlueprintPreview, Problem } from '@nexumplus/core/api-types';
import { computed, onScopeDispose, reactive, ref, shallowRef } from 'vue';
import { ApiError } from '../api/client.ts';
import { hasErrors } from '../automations/problems.ts';
import { useSessionStore } from '../stores/session.ts';

const PAUSE_MS = 500;

/** The text of a blueprint being written, checked by the server at each pause. */
export function useBlueprintEditor(saved: string) {
  const { api } = useSessionStore();
  const text = ref(saved);
  const problems = shallowRef<readonly Problem[]>([]);
  const head = shallowRef<BlueprintPreview['blueprint']>(null);
  const pointed = ref(0);
  const busy = ref(false);
  const isUnchecked = ref(true);
  let version = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function check(): Promise<void> {
    clearTimeout(timer);
    while (isUnchecked.value) {
      const asked = version;
      const result = await api.blueprints.preview({ text: text.value });
      if (asked !== version) continue;
      problems.value = result.problems;
      head.value = result.blueprint;
      isUnchecked.value = false;
    }
  }
  /** Saving will tell what is wrong. */
  function ignore(caught: unknown): void {
    if (!(caught instanceof ApiError)) throw caught;
  }

  function setText(next: string): void {
    if (next === text.value) return;
    text.value = next;
    version += 1;
    isUnchecked.value = true;
    clearTimeout(timer);
    timer = setTimeout(() => void check().catch(ignore), PAUSE_MS);
  }

  /** Whether it can be kept. Otherwise its first problem comes into view. */
  async function settle(): Promise<boolean> {
    await check();
    if (!hasErrors(problems.value)) return true;
    pointed.value += 1;
    return false;
  }

  onScopeDispose(() => {
    version += 1;
    isUnchecked.value = false;
    clearTimeout(timer);
  });

  return reactive({ text, content: undefined, problems, head, pointed, busy, isChanged: computed(() => text.value !== saved), setText, settle });
}
