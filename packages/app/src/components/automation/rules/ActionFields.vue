<script setup lang="ts">
import type { Capability } from '@nexumplus/core/api-types';
import { AUTOMATION_LIMITS } from '@nexumplus/core/api-limits';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { isFields, isRange, newCondition, read, textAt, type ActionKind } from '../../../automations/content.ts';
import { fit, isNumber } from '../../../automations/values.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import { useRuleText } from '../../../composables/rule-text.ts';
import { isNumeric } from '../../../devices/capabilities.ts';
import { useAutomationsStore } from '../../../stores/automations.ts';
import CheckItem from '../../CheckItem.vue';
import BlueprintFields from './BlueprintFields.vue';
import ConditionEditor from './ConditionEditor.vue';
import DrawnInput from './DrawnInput.vue';
import DurationInput from './DurationInput.vue';
import OptionalPart from './OptionalPart.vue';
import PointsEditor from './PointsEditor.vue';
import RuleField from './RuleField.vue';
import TargetField from './TargetField.vue';
import ValueInput from './ValueInput.vue';

/** Everything an action takes, but the actions inside it. */
const props = defineProps<{ path: string; kind: ActionKind }>();

const { t } = useI18n();
const rules = useRuleEditor();
const say = useRuleText();
const automations = useAutomationsStore();

const action = computed(() => {
  const value = read(rules.content, props.path);
  return isFields(value) ? value : {};
});
const main = computed(() => action.value[props.kind]);
const at = (key: string) => `${props.path}/${key}`;
const set = (key: string, value: unknown) => rules.set(at(key), value);

const accepts: Partial<Record<ActionKind, (capability: Capability) => boolean>> = {
  set: ({ kind, isPersonOnly }) => !isPersonOnly && kind !== 'action',
  act: ({ kind, isPersonOnly }) => !isPersonOnly && kind === 'action',
  play: ({ kind, isPersonOnly }) => !isPersonOnly && (kind === 'level' || kind === 'position'),
  end_pattern: ({ kind, isPersonOnly }) => !isPersonOnly && (kind === 'level' || kind === 'position'),
};
const capability = computed(() => say.capabilityOf(String(main.value)));
const numeric = computed(() => (capability.value && isNumeric(capability.value) ? capability.value : undefined));

function chooseTarget(target: string): void {
  const next = say.capabilityOf(target);
  if (props.kind !== 'set') set(props.kind, target);
  else rules.set(props.path, { ...action.value, set: target, to: fit(next, action.value.to) });
}

/** A duration only goes with a loop. */
function setLoop(isLoop: boolean): void {
  const rest = Object.fromEntries(Object.entries(action.value).filter(([key]) => key !== 'for' && key !== 'loop'));
  rules.set(props.path, isLoop ? { ...action.value, loop: true } : rest);
}

const others = computed(() => {
  const known = (automations.list ?? []).filter(({ id }) => id !== rules.self).map(({ id, name }) => ({ value: id, title: name }));
  const current = textAt(rules.content, at(props.kind));
  return current === '' || known.some(({ value }) => value === current) ? known : [...known, { value: current, title: automations.nameOf(current) }];
});
const repeats = computed(() => [
  { value: 'times', title: t('editor.repeatTimes') },
  { value: 'forever', title: t('editor.repeatForever') },
]);
const finishes = computed(() => (['safe', 'as_is'] as const).map((value) => ({ value, title: t(`editor.finishChoices.${value}`) })));
const interpolations = computed(() => (['linear', 'step'] as const).map((value) => ({ value, title: t(`editor.interpolations.${value}`) })));
const isOptional = computed(() => ['set', 'act', 'play', 'end_pattern'].includes(props.kind));
</script>

<template>
  <TargetField v-if="accepts[kind]" :key="kind" :path="at(kind)" from="capability" :accept="accepts[kind]!" @choose="chooseTarget" />

  <BlueprintFields v-if="kind === 'blueprint'" :path="path" />
  <template v-else-if="kind === 'set'">
    <RuleField v-slot="{ wrong }" :label="t('editor.value')" :path="at('to')">
      <DrawnInput
        v-if="isNumber(capability, action.to) || isRange(action.to)"
        :model-value="action.to"
        of="number"
        :label="t('editor.value')"
        :min="numeric?.min"
        :max="numeric?.max"
        :suffix="numeric?.unit"
        :wrong="wrong"
        @update:model-value="(value) => set('to', value)"
      />
      <ValueInput v-else :model-value="action.to" :source="capability" :label="t('editor.value')" :wrong="wrong" @update:model-value="(value) => set('to', value)" />
    </RuleField>
  </template>
  <RuleField v-else-if="kind === 'wait'" v-slot="{ wrong }" :label="t('editor.for')" :path="at('wait')">
    <DrawnInput :model-value="main" of="duration" :label="t('editor.for')" :wrong="wrong" @update:model-value="(value) => set('wait', value)" />
  </RuleField>
  <ConditionEditor v-else-if="kind === 'wait_until'" :path="at('wait_until')" />
  <RuleField v-else-if="kind === 'repeat'" v-slot="{ id, wrong }" :label="t('editor.actionKinds.repeat')" :path="at('repeat')">
    <v-select
      :id="id"
      :model-value="main === 'forever' ? 'forever' : 'times'"
      :items="repeats"
      :disabled="rules.locked"
      hide-details
      class="choice"
      @update:model-value="(value) => set('repeat', value === 'forever' ? value : 2)"
    />
    <DrawnInput v-if="main !== 'forever'" :model-value="main" of="number" :label="t('editor.repeatTimes')" :min="1" :wrong="wrong" @update:model-value="(value) => set('repeat', value)" />
  </RuleField>
  <RuleField
    v-else-if="kind === 'start_automation' || kind === 'stop_automation'"
    v-slot="{ id, wrong }"
    :label="t('editor.automation')"
    :path="at(kind)"
  >
    <v-select :id="id" :model-value="main || null" :items="others" :error="wrong" :disabled="rules.locked" hide-details @update:model-value="(value) => set(kind, value)" />
  </RuleField>
  <RuleField v-else-if="kind === 'finish'" v-slot="{ id, wrong }" :label="t('editor.actionKinds.finish')" :path="at('finish')">
    <v-select :id="id" :model-value="main" :items="finishes" :error="wrong" :disabled="rules.locked" hide-details @update:model-value="(value) => set('finish', value)" />
  </RuleField>
  <template v-else-if="kind === 'play'">
    <PointsEditor :path="path" :capability="capability" />
    <RuleField v-slot="{ id, wrong }" :label="t('editor.interpolation')" :path="at('interpolation')">
      <v-select
        :id="id"
        :model-value="action.interpolation ?? 'linear'"
        :items="interpolations"
        :error="wrong"
        :disabled="rules.locked"
        hide-details
        @update:model-value="(value) => set('interpolation', value)"
      />
    </RuleField>
    <CheckItem :model-value="action.loop === true" :label="t('editor.loop')" :disabled="rules.locked" @update:model-value="setLoop" />
  </template>

  <CheckItem
    v-if="isOptional"
    :model-value="action.optional === true"
    :label="t('editor.optional')"
    :disabled="rules.locked"
    @update:model-value="(value) => set('optional', value || undefined)"
  />
  <div class="parts">
    <OptionalPart v-if="kind === 'set' && (numeric || action.over !== undefined)" v-slot="{ wrong, value, set: put }" :path="at('over')" :label="t('editor.over')" initial="5s">
      <DrawnInput :model-value="value" of="duration" :label="t('editor.over')" :wrong="wrong" @update:model-value="put" />
    </OptionalPart>
    <OptionalPart
      v-if="kind === 'act' || (kind === 'play' && (action.loop === true || action.for !== undefined))"
      v-slot="{ wrong, value, set: put }"
      :path="at('for')"
      :label="t('editor.for')"
      :initial="kind === 'act' ? '1s' : '30s'"
    >
      <DrawnInput :model-value="value" of="duration" :label="t('editor.for')" :wrong="wrong" @update:model-value="put" />
    </OptionalPart>
    <OptionalPart v-if="kind === 'play'" v-slot="{ wrong, value, set: put }" :path="at('lasts')" :label="t('editor.lasts')" initial="2s">
      <DurationInput :model-value="value" :label="t('editor.lasts')" :wrong="wrong" @update:model-value="put" />
    </OptionalPart>
    <OptionalPart v-if="kind === 'wait_until'" v-slot="{ wrong, value, set: put }" :path="at('at_most')" :label="t('editor.atMost')" initial="1m">
      <DrawnInput :model-value="value" of="duration" :label="t('editor.atMost')" :wrong="wrong" @update:model-value="put" />
    </OptionalPart>
    <OptionalPart v-if="kind === 'repeat'" :path="at('until')" :label="t('editor.until')" :initial="newCondition('attribute')">
      <ConditionEditor :path="at('until')" bare />
    </OptionalPart>
    <OptionalPart v-if="kind !== 'blueprint'" v-slot="{ id, wrong, value, set: put }" :path="at('note')" :label="t('editor.note')" initial="">
      <v-text-field
        :id="id"
        :model-value="String(value)"
        :maxlength="AUTOMATION_LIMITS.noteLength"
        :error="wrong"
        :disabled="rules.locked"
        hide-details
        autocomplete="off"
        @update:model-value="put"
      />
    </OptionalPart>
  </div>
</template>

<style scoped>
.parts {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}

.parts > .field {
  flex: 1 1 320px;
}

.choice {
  flex: 1 1 100%;
}
</style>
