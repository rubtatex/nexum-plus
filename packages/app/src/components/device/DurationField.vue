<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import LabeledField from '../LabeledField.vue';

/** A duration in seconds, over a model in milliseconds. Put back in its range on leaving the field. */
const props = defineProps<{ range: { min: number; max: number }; disabled: boolean }>();
const duration = defineModel<number>({ required: true });

const { t } = useI18n();
const draft = ref<string>();
const text = computed(() => draft.value ?? String(duration.value / 1_000));

function onInput(value: string | number): void {
  draft.value = String(value);
  const ms = Math.round(Number(value) * 1_000);
  if (draft.value !== '' && ms >= props.range.min && ms <= props.range.max) duration.value = ms;
}

function onBlur(): void {
  const ms = Math.round(Number(draft.value) * 1_000);
  if (draft.value) duration.value = Math.min(Math.max(ms || props.range.min, props.range.min), props.range.max);
  draft.value = undefined;
}
</script>

<template>
  <LabeledField v-slot="{ id }" :label="t('device.duration')">
    <v-text-field
      :id="id"
      :model-value="text"
      :disabled="disabled"
      :min="range.min / 1_000"
      :max="range.max / 1_000"
      type="number"
      step="any"
      suffix="s"
      hide-details
      @update:model-value="onInput"
      @blur="onBlur"
    />
  </LabeledField>
</template>
