<script setup lang="ts">
import type { Problem } from '@nexumplus/core/api-types';
import { useI18n } from 'vue-i18n';
import { useRuleText } from '../../composables/rule-text.ts';
import ProblemLine from '../automation/ProblemLine.vue';

/** What is wrong with a text that is not being written here. */
const props = defineProps<{
  problems: readonly Problem[];
  /** What a blueprint asks for, by key: the name says more than a line of a text that is not shown. */
  inputs?: ReadonlyMap<string, string>;
}>();

const { t } = useI18n();
const say = useRuleText();
function where({ path, line }: Problem): string | undefined {
  const key = /\/with\/([^/]+)$/.exec(path)?.[1];
  if (props.inputs && key !== undefined) return props.inputs.get(key) ?? key;
  return line === null ? undefined : t('automations.line', { line });
}
</script>

<template>
  <div v-if="problems.length > 0">
    <ProblemLine v-for="(problem, index) in problems" :key="index" :severity="problem.severity" v-bind="say.problem(problem)">
      <template v-if="where(problem)">{{ where(problem) }}{{ ' \u00B7 ' }}</template>
    </ProblemLine>
  </div>
</template>
