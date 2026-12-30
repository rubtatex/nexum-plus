<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { CONDITION_KINDS, conditionKindOf, isFields, newCondition, read, type ConditionKind } from '../../../automations/content.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import ComparisonFields from './ComparisonFields.vue';
import ConditionList from './ConditionList.vue';
import DaysInput from './DaysInput.vue';
import DeviceState from './DeviceState.vue';
import OptionalPart from './OptionalPart.vue';
import ProblemsAt from './ProblemsAt.vue';
import RuleField from './RuleField.vue';

/** One condition, with those inside it. */
const props = defineProps<{ path: string; label?: string; /** What is wrong with the whole is said around it. */ bare?: boolean }>();

const { t } = useI18n();
const rules = useRuleEditor();
const condition = computed(() => read(rules.content, props.path));
const kind = computed(() => conditionKindOf(condition.value));
const kinds = computed(() => CONDITION_KINDS.map((value) => ({ value, title: t(`editor.conditionKinds.${value}`) })));

/** What is inside goes along where it can. */
function change(next: ConditionKind): void {
  const before = isFields(condition.value) ? condition.value : {};
  const inner = Array.isArray(before.all ?? before.any) ? (before.all ?? before.any) : undefined;
  if ((next === 'all' || next === 'any') && kind.value !== undefined) {
    const isEmpty = kind.value === 'attribute' || kind.value === 'capability' ? before[kind.value] === '' : false;
    rules.set(props.path, inner ? { [next]: inner } : isEmpty ? newCondition(next) : { [next]: [before] });
  } else if (next === 'not' && kind.value !== undefined) rules.set(props.path, { not: before });
  else rules.set(props.path, newCondition(next));
}
</script>

<template>
  <div class="condition" role="group" :aria-label="label ?? t('editor.addCondition')">
    <RuleField v-slot="{ id }" :label="label ?? t('editor.addCondition')" :path="`${path}#kind`">
      <v-select :id="id" :model-value="kind ?? null" :items="kinds" :disabled="rules.locked" hide-details @update:model-value="(next) => next && change(next)" />
    </RuleField>
    <ProblemsAt v-if="!bare" :path="path" />
    <ComparisonFields v-if="kind === 'attribute' || kind === 'capability'" :key="kind" :path="path" :from="kind" />
    <DeviceState v-else-if="kind === 'device'" :path="path" name="is" />
    <div v-else-if="kind === 'time'" class="parts">
      <OptionalPart
        v-for="name in (['after', 'before'] as const)"
        :key="name"
        v-slot="{ id, wrong, value, set }"
        :path="`${path}/${name}`"
        :label="t(`editor.hours.${name}`)"
        :initial="name === 'after' ? '20:00' : '08:00'"
      >
        <v-text-field :id="id" :model-value="String(value)" type="time" :error="wrong" :disabled="rules.locked" hide-details @update:model-value="set" />
      </OptionalPart>
      <OptionalPart v-slot="{ value, set }" :path="`${path}/days`" :label="t('editor.days')" :initial="['mon', 'tue', 'wed', 'thu', 'fri']">
        <DaysInput :model-value="value" @update:model-value="set" />
      </OptionalPart>
    </div>
    <div v-else-if="kind === 'all' || kind === 'any'" class="nested"><ConditionList :path="`${path}/${kind}`" /></div>
    <div v-else-if="kind === 'not'" class="nested"><ConditionEditor :path="`${path}/not`" /></div>
  </div>
</template>

<style scoped>
.condition {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.parts {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}

.parts > .field {
  flex: 1 1 200px;
}

.nested {
  padding-left: 12px;
  border-left: 2px solid rgb(var(--v-theme-outline));
}
</style>
