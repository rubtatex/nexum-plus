<script setup lang="ts">
import { nextTick, useTemplateRef, watch } from 'vue';
import { isLinked } from '../../automations/content.ts';
import type { AutomationEditor } from '../../automations/editor.ts';
import { provideRuleEditor } from '../../composables/rule-editor.ts';
import { useBlueprints } from '../../stores/blueprints.ts';
import LinkedBody from './rules/LinkedBody.vue';
import RulesBody from './rules/RulesBody.vue';

/** The rules of an automation, drawn, or what the blueprint it was made from asks for. */
const props = defineProps<{ editor: AutomationEditor }>();
// Their names, for the actions that are not open.
useBlueprints();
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
  <div ref="root">
    <LinkedBody v-if="isLinked(editor.content)" />
    <RulesBody v-else />
  </div>
</template>
