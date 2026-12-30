<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRuleEditor } from '../../../composables/rule-editor.ts';

/** A number being typed: it counts as soon as it is one, and comes back as it was otherwise. */
defineProps<{ label?: string | undefined; min?: number | undefined; max?: number | undefined; suffix?: string | undefined; wrong?: boolean }>();
const number = defineModel<unknown>({ required: true });

const rules = useRuleEditor();
const draft = ref<string>();
const text = computed(() => draft.value ?? (typeof number.value === 'number' ? String(number.value) : ''));

function onInput(value: string | number | null): void {
  draft.value = String(value ?? '');
  if (draft.value.trim() !== '' && Number.isFinite(Number(draft.value))) number.value = Number(draft.value);
}
</script>

<template>
  <v-text-field
    :model-value="text"
    :aria-label="label"
    :min="min"
    :max="max"
    :suffix="suffix"
    :error="wrong"
    :disabled="rules.locked"
    type="number"
    step="any"
    inputmode="decimal"
    hide-details
    class="number"
    @update:model-value="onInput"
    @blur="draft = undefined"
  />
</template>

<style scoped>
.number {
  flex: 1 1 84px;
  min-width: 64px;
}
</style>
