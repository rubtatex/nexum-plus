<script setup lang="ts">
import { BLUEPRINT_LIMITS } from '@nexumplus/core/api-limits';
import type { Attribute, BlueprintInput, Capability } from '@nexumplus/core/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { textAt } from '../../../automations/content.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import { useRuleText } from '../../../composables/rule-text.ts';
import { useAutomationsStore } from '../../../stores/automations.ts';
import { useDevicesStore } from '../../../stores/devices.ts';
import DurationInput from './DurationInput.vue';
import NumberInput from './NumberInput.vue';
import RuleField from './RuleField.vue';
import TargetField from './TargetField.vue';

/** One thing a blueprint asks for. Its name and its description are the words of its author: text, and nothing else. */
const props = defineProps<{ path: string; input: BlueprintInput; value: unknown }>();
const emit = defineEmits<{ change: [value: unknown] }>();

const { t } = useI18n();
const rules = useRuleEditor();
const devices = useDevicesStore();
const automations = useAutomationsStore();
const say = useRuleText();

/** What it has when nothing is filled in. */
const shown = computed(() => props.value ?? props.input.default);

const isAsked = ({ kind, ...rest }: Attribute | Capability) =>
  (props.input.kinds?.includes(kind) ?? true) && (props.input.unit === undefined || ('unit' in rest && rest.unit === props.input.unit));
const acceptCapability = (capability: Capability) => isAsked(capability) && !(props.input.drives && capability.isPersonOnly);

interface Item {
  value: string;
  title: string;
}
/** One that is no longer there stays. */
const keep = (items: Item[], current: string, title: (id: string) => string) =>
  current === '' || items.some(({ value }) => value === current) ? items : [...items, { value: current, title: title(current) }];
const items = computed<Item[]>(() => {
  const current = textAt(rules.content, props.path);
  if (props.input.type === 'automation') {
    const others = (automations.list ?? []).filter(({ id }) => id !== rules.self);
    return keep(others.map(({ id, name }) => ({ value: id, title: name })), current, automations.nameOf);
  }
  const { integration, has } = props.input;
  const suited = devices.list.filter(
    (device) => (integration === undefined || device.integration === integration) && (has === undefined || device.capabilities.some(({ kind }) => kind === has)),
  );
  return keep(suited.map(({ id }) => ({ value: id, title: say.deviceName(id) })), current, say.deviceName);
});
const choices = computed(() => props.input.options?.map(({ value, label }) => ({ value, title: label })) ?? []);
const answers = computed(() => [true, false].map((value) => ({ value, title: t(value ? 'common.yes' : 'common.no') })));
</script>

<template>
  <div class="input">
    <TargetField
      v-if="input.type === 'capability' || input.type === 'attribute'"
      :path="path"
      :from="input.type"
      :label="input.name"
      :accept="acceptCapability"
      :accept-attribute="isAsked"
      @choose="(target) => emit('change', target)"
    />
    <RuleField v-else v-slot="{ id, wrong }" :label="input.name" :path="path">
      <v-select
        v-if="input.type === 'device' || input.type === 'automation'"
        :id="id"
        :model-value="shown || null"
        :items="items"
        :error="wrong"
        :disabled="rules.locked"
        hide-details
        @update:model-value="(value: unknown) => emit('change', value)"
      />
      <v-select
        v-else-if="input.type === 'choice' || input.type === 'boolean'"
        :id="id"
        :model-value="shown ?? null"
        :items="input.type === 'choice' ? choices : answers"
        :error="wrong"
        :disabled="rules.locked"
        hide-details
        @update:model-value="(value: unknown) => emit('change', value)"
      />
      <NumberInput
        v-else-if="input.type === 'number'"
        :model-value="shown"
        :label="input.name"
        :min="input.min"
        :max="input.max"
        :suffix="input.unit"
        :wrong="wrong"
        @update:model-value="(value) => emit('change', value)"
      />
      <DurationInput v-else-if="input.type === 'duration'" :model-value="shown" :label="input.name" :wrong="wrong" @update:model-value="(value) => emit('change', value)" />
      <v-text-field
        v-else
        :id="id"
        :model-value="shown ?? ''"
        :type="input.type === 'time' ? 'time' : 'text'"
        :maxlength="input.type === 'text' ? (input.maxLength ?? BLUEPRINT_LIMITS.textLength) : undefined"
        :error="wrong"
        :disabled="rules.locked"
        hide-details
        autocomplete="off"
        @update:model-value="(value: string) => emit('change', value)"
      />
    </RuleField>
    <p v-if="input.description" class="muted description">{{ input.description }}</p>
  </div>
</template>

<style scoped>
.input {
  min-width: 0;
}

.description {
  margin: 4px 0 0;
  overflow-wrap: anywhere;
  white-space: pre-line;
}
</style>
