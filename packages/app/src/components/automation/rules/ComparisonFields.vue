<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { isFields, read } from '../../../automations/content.ts';
import { fit, isNumber } from '../../../automations/values.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import { useRuleText } from '../../../composables/rule-text.ts';
import RuleField from './RuleField.vue';
import TargetField from './TargetField.vue';
import ValueInput from './ValueInput.vue';

/** What a value of a device is compared with, in a condition or a trigger. */
const props = defineProps<{ path: string; from: 'capability' | 'attribute'; changes?: boolean }>();

const { t } = useI18n();
const rules = useRuleEditor();
const say = useRuleText();

const KEYS = ['is', 'above', 'below', 'changes'];
type Kind = 'is' | 'above' | 'below' | 'between' | 'changes';

const item = computed(() => {
  const value = read(rules.content, props.path);
  return isFields(value) ? value : {};
});
const sourceOf = (target: unknown) => (props.from === 'capability' ? say.capabilityOf(String(target)) : say.attributeOf(String(target)));
const source = computed(() => sourceOf(item.value[props.from]));
const kind = computed<Kind>(() => {
  if ('changes' in item.value) return 'changes';
  if ('above' in item.value && 'below' in item.value) return 'between';
  return 'above' in item.value ? 'above' : 'below' in item.value ? 'below' : 'is';
});
const isNumeric = computed(() => isNumber(source.value, item.value.is ?? item.value.above ?? item.value.below));
const kinds = computed(() =>
  (['is', 'above', 'below', 'between', 'changes'] as const)
    .filter((value) => value === kind.value || (value === 'changes' ? props.changes : value === 'is' || isNumeric.value))
    .map((value) => ({ value, title: t(`editor.comparisons.${value}`) })),
);
const shown = computed(() => (kind.value === 'between' ? (['above', 'below'] as const) : kind.value === 'changes' ? [] : [kind.value]));

/** What is neither the target nor the comparison stays. */
function rewrite(target: unknown, comparison: Record<string, unknown>): void {
  const others = Object.entries(item.value).filter(([key]) => key !== props.from && !KEYS.includes(key));
  rules.set(props.path, { [props.from]: target, ...comparison, ...Object.fromEntries(others) });
}
const comparison = (next: Kind, target: ReturnType<typeof sourceOf>): Record<string, unknown> => {
  const { is, above, below } = item.value;
  const value = fit(target, is ?? above ?? below ?? 0);
  if (next === 'changes') return { changes: true };
  if (next === 'between') return { above: above ?? value, below: below ?? value };
  return { [next]: value };
};
function choose(target: string): void {
  const next = sourceOf(target);
  const isKept = kind.value === 'is' || kind.value === 'changes' || !next || isNumber(next, undefined);
  rewrite(target, comparison(isKept ? kind.value : 'is', next));
}
</script>

<template>
  <TargetField :path="`${path}/${from}`" :from="from" :accept="({ kind: of }) => of !== 'action'" @choose="choose" />
  <div class="row">
    <RuleField v-slot="{ id }" :label="t('editor.comparison')" :path="`${path}/changes`">
      <v-select
        :id="id"
        :model-value="kind"
        :items="kinds"
        :disabled="rules.locked"
        hide-details
        @update:model-value="(next) => rewrite(item[from], comparison(next, source))"
      />
    </RuleField>
    <RuleField
      v-for="key in shown"
      :key="key"
      v-slot="{ wrong }"
      :label="kind === 'between' ? t(`editor.comparisons.${key}`) : t('editor.value')"
      :path="`${path}/${key}`"
    >
      <ValueInput
        :model-value="item[key]"
        :source="source"
        :label="kind === 'between' ? t(`editor.comparisons.${key}`) : t('editor.value')"
        :wrong="wrong"
        @update:model-value="(value) => rules.set(`${path}/${key}`, value)"
      />
    </RuleField>
  </div>
</template>

<style scoped>
.row {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}

.row > .field {
  flex: 1 1 200px;
}
</style>
