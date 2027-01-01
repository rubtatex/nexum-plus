<script setup lang="ts">
import { computed, ref, watch, watchEffect } from 'vue';
import { useI18n } from 'vue-i18n';
import { read } from '../../../automations/content.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import { useRuleText } from '../../../composables/rule-text.ts';
import CheckItem from '../../CheckItem.vue';
import ProblemsAt from './ProblemsAt.vue';

/** The critical controls that may move without anyone there to confirm, each to be accepted by whoever writes the automation. */
const PLACE = '/allow_critical_unattended';

const { t } = useI18n();
const rules = useRuleEditor();
const say = useRuleText();

const accepted = computed(() => {
  const list = read(rules.content, PLACE);
  return Array.isArray(list) ? list.map(String) : [];
});
/** One that was accepted stays in sight even when nothing moves it any more. */
const controls = computed(() => [...new Set([...rules.critical, ...accepted.value])]);

/** One that only starts by hand asks whoever starts it. Once shown, they stay: unchecking the last one must not take it away. */
const isNeeded = ref(false);
watchEffect(() => {
  if (accepted.value.length > 0 || rules.problems.some(({ code }) => code === 'critical_unattended')) isNeeded.value = true;
});

// Accepting everything at once does not hold for a blueprint: nothing is accepted until someone does it by name.
watch(
  () => read(rules.content, PLACE) === true,
  (isWhole) => isWhole && rules.set(PLACE, undefined),
  { immediate: true },
);

function accept(control: string, isAccepted: boolean): void {
  const others = accepted.value.filter((other) => other !== control);
  const next = isAccepted ? [...others, control] : others;
  rules.set(PLACE, next.length > 0 ? next : undefined);
}
</script>

<template>
  <fieldset v-if="isNeeded && controls.length > 0" class="accepted">
    <legend class="muted">{{ t('editor.unattended') }}</legend>
    <CheckItem
      v-for="control in controls"
      :key="control"
      :model-value="accepted.includes(control)"
      :label="say.target(control)"
      :disabled="rules.locked"
      @update:model-value="(isAccepted) => accept(control, isAccepted)"
    />
  </fieldset>
  <ProblemsAt :path="PLACE" />
</template>

<style scoped>
.accepted {
  margin: 0;
  padding: 0;
  border: 0;
}
</style>
