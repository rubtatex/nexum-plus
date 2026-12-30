<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { isNumber, type Source } from '../../../automations/values.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import NumberInput from './NumberInput.vue';

/** One value of a command or of an attribute, typed as that takes it. */
const props = defineProps<{ source: Source | undefined; label: string; wrong?: boolean; isSetting?: boolean }>();
const value = defineModel<unknown>({ required: true });

const { t } = useI18n();
const rules = useRuleEditor();

const options = computed(() => {
  const { source } = props;
  if (source?.kind === 'choice') return source.options.map((option) => ({ value: option.value, title: option.label }));
  if (source ? source.kind === 'text' || isNumber(source, value.value) : typeof value.value !== 'boolean') return undefined;
  const words = source && 'sensitivity' in source ? ([t('device.on'), t('device.off')] as const) : ([t('common.yes'), t('common.no')] as const);
  return [
    { value: true, title: words[0] },
    { value: false, title: words[1] },
  ];
});
const numeric = computed(() => (props.source && 'min' in props.source ? props.source : undefined));
const unit = computed(() => (props.source && 'unit' in props.source ? props.source.unit : undefined));
</script>

<template>
  <NumberInput
    v-if="isNumber(source, value)"
    v-model="value"
    :label="label"
    :min="numeric?.min"
    :max="numeric?.max"
    :suffix="unit"
    :wrong="wrong ?? false"
  />
  <v-select
    v-else-if="options"
    v-model="value"
    :items="options"
    :aria-label="label"
    :error="wrong"
    :disabled="rules.locked"
    hide-details
    class="value"
  />
  <v-text-field
    v-else
    :model-value="String(value ?? '')"
    :aria-label="label"
    :error="wrong"
    :disabled="rules.locked"
    hide-details
    autocomplete="off"
    class="value"
    @update:model-value="(text: string) => (value = text)"
  />
</template>

<style scoped>
.value {
  flex: 1 1 120px;
  min-width: 0;
}
</style>
