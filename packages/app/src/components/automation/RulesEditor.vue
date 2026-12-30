<script setup lang="ts">
import { nextTick, useTemplateRef, watch } from 'vue';
import type { AutomationEditor } from '../../automations/editor.ts';
import { provideRuleEditor } from '../../composables/rule-editor.ts';
import RulesBody from './rules/RulesBody.vue';

/** The rules of an automation, drawn. */
const props = defineProps<{ editor: AutomationEditor }>();
const root = useTemplateRef<HTMLElement>('root');

async function follow(path: string, by?: -1 | 1): Promise<void> {
  await nextTick();
  const item = root.value?.querySelector<HTMLElement>(`[data-path="${path}"]`);
  const button = by === undefined ? undefined : item?.querySelector<HTMLButtonElement>(`:scope > .body [data-move="${by}"]`);
  item?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  (button?.disabled === false ? button : item?.querySelector<HTMLElement>(':scope > .head'))?.focus({ preventScroll: true });
}
const { reveal } = provideRuleEditor({ editor: props.editor, onMove: (path, by) => void follow(path, by) });

/** Brings the first thing to fix into view. */
watch(
  () => props.editor.pointed,
  () => {
    const problem = props.editor.problems.find(({ severity }) => severity === 'error');
    const item = problem && reveal(problem.path);
    if (item !== undefined) void follow(item);
  },
  { immediate: true },
);
</script>

<template>
  <div ref="root"><RulesBody /></div>
</template>
