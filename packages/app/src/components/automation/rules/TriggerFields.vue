<script setup lang="ts">
import { AUTOMATION_LIMITS } from '@nexumplus/core/api-limits';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { read, textAt, triggerKindOf } from '../../../automations/content.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import { useAutomationsStore } from '../../../stores/automations.ts';
import ComparisonFields from './ComparisonFields.vue';
import DaysInput from './DaysInput.vue';
import DeviceState from './DeviceState.vue';
import OptionalPart from './OptionalPart.vue';
import RuleField from './RuleField.vue';

/** What starts an automation, by itself or with a button. */
const props = defineProps<{ path: string }>();

const { t } = useI18n();
const rules = useRuleEditor();
const automations = useAutomationsStore();

const at = (key: string) => read(rules.content, `${props.path}/${key}`);
const kind = computed(() => triggerKindOf(read(rules.content, props.path)));
const others = computed(() => {
  const known = (automations.list ?? []).map(({ id, name }) => ({ value: id, title: name }));
  const current = textAt(rules.content, `${props.path}/automation`);
  return current === '' || known.some(({ value }) => value === current) ? known : [...known, { value: current, title: current }];
});
const ends = computed(() => (['completed', 'stopped', 'failed', 'any'] as const).map((value) => ({ value, title: t(`editor.endChoices.${value}`) })));
</script>

<template>
  <ComparisonFields v-if="kind === 'attribute' || kind === 'capability'" :path="path" :from="kind" changes />
  <DeviceState v-else-if="kind === 'device'" :path="path" name="becomes" />
  <div v-else-if="kind === 'time'" class="parts">
    <RuleField v-slot="{ id, wrong }" :label="t('editor.time')" :path="`${path}/time`">
      <v-text-field
        :id="id"
        :model-value="String(at('time'))"
        type="time"
        :error="wrong"
        :disabled="rules.locked"
        hide-details
        @update:model-value="(value) => rules.set(`${path}/time`, value)"
      />
    </RuleField>
    <OptionalPart v-slot="{ value, set }" :path="`${path}/days`" :label="t('editor.days')" :initial="['mon', 'tue', 'wed', 'thu', 'fri']">
      <DaysInput :model-value="value" @update:model-value="set" />
    </OptionalPart>
  </div>
  <RuleField v-else-if="kind === 'button'" v-slot="{ id, wrong }" :label="t('editor.buttonLabel')" :path="`${path}/button`">
    <v-text-field
      :id="id"
      :model-value="textAt(rules.content, `${path}/button`)"
      :placeholder="t('automations.start')"
      :maxlength="AUTOMATION_LIMITS.buttonLength"
      :error="wrong"
      :disabled="rules.locked"
      hide-details
      autocomplete="off"
      @update:model-value="(value) => rules.set(`${path}/button`, value.trim() === '' ? true : value)"
    />
  </RuleField>
  <div v-else-if="kind === 'automation'" class="parts">
    <RuleField v-slot="{ id, wrong }" :label="t('editor.automation')" :path="`${path}/automation`">
      <v-select
        :id="id"
        :model-value="at('automation') || null"
        :items="others"
        :error="wrong"
        :disabled="rules.locked"
        hide-details
        @update:model-value="(value) => rules.set(`${path}/automation`, value)"
      />
    </RuleField>
    <RuleField v-slot="{ id, wrong }" :label="t('editor.ends')" :path="`${path}/ends`">
      <v-select
        :id="id"
        :model-value="at('ends')"
        :items="ends"
        :error="wrong"
        :disabled="rules.locked"
        hide-details
        @update:model-value="(value) => rules.set(`${path}/ends`, value)"
      />
    </RuleField>
  </div>
</template>

<style scoped>
.parts {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}

.parts > .field {
  flex: 1 1 200px;
}
</style>
