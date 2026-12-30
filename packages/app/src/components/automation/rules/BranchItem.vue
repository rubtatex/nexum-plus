<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { isFields, read } from '../../../automations/content.ts';
import { actionIcons } from '../../../brand/icons.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import { useRuleText } from '../../../composables/rule-text.ts';
import ActionList from './ActionList.vue';
import ConditionEditor from './ConditionEditor.vue';
import NumberInput from './NumberInput.vue';
import OptionalPart from './OptionalPart.vue';
import RuleItem from './RuleItem.vue';

/** One of the ways an action can go. */
const props = defineProps<{ path: string; kind: 'choose' | 'pick' | 'together'; number: number }>();

const { t } = useI18n();
const rules = useRuleEditor();
const say = useRuleText();
const branch = computed(() => {
  const value = read(rules.content, props.path);
  return isFields(value) ? value : {};
});
const title = computed(() =>
  props.kind === 'choose' ? t('editor.if', { condition: say.condition(branch.value.if) }) : t('editor.branch', { number: props.number }),
);
const details = computed(() => ('weight' in branch.value ? [t('editor.chance', { weight: String(branch.value.weight) })] : []));
</script>

<template>
  <RuleItem :path="path" :icon="actionIcons[kind]" :title="title" :details="details">
    <ConditionEditor v-if="kind === 'choose'" :path="`${path}/if`" />
    <OptionalPart v-else-if="kind === 'pick'" v-slot="{ wrong, value, set }" :path="`${path}/weight`" :label="t('editor.weight')" :initial="1">
      <NumberInput :model-value="value" :label="t('editor.weight')" :min="0" :wrong="wrong" @update:model-value="set" />
    </OptionalPart>
    <template #inner><ActionList :path="`${path}/actions`" :label="title" /></template>
  </RuleItem>
</template>
