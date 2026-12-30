<script setup lang="ts">
import { computed, useId } from 'vue';
import { useI18n } from 'vue-i18n';
import { useProblemsAt, useRuleEditor } from '../../../composables/rule-editor.ts';
import ProblemLine from '../ProblemLine.vue';

/** A field over one place of the content, with what is wrong there under it. `optional` can be taken away. */
const props = defineProps<{ label: string; path: string; optional?: boolean }>();

const { t } = useI18n();
const rules = useRuleEditor();
const id = useId();
const problems = useProblemsAt(() => props.path);
const isWrong = computed(() => problems.value.some(({ severity }) => severity === 'error'));
</script>

<template>
  <div class="field" role="group" :aria-label="label">
    <label :for="id" class="muted">{{ label }}</label>
    <div class="line">
      <div class="controls"><slot :id="id" :wrong="isWrong" /></div>
      <v-btn
        v-if="optional"
        icon="$close"
        :disabled="rules.locked"
        :aria-label="t('editor.removeOf', { name: label })"
        color="raised"
        size="44"
        @click="rules.set(path, undefined)"
      />
    </div>
    <ProblemLine v-for="({ severity, text, detail }, index) in problems" :key="index" :severity="severity" :text="text" :detail="detail" />
  </div>
</template>

<style scoped>
.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.line {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.controls {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
</style>
