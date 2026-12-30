<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { isRange } from '../../../automations/content.ts';
import { icons } from '../../../brand/icons.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import DurationInput from './DurationInput.vue';
import NumberInput from './NumberInput.vue';

/** A number or a duration, given or drawn at random between two. */
const props = defineProps<{
  of: 'number' | 'duration';
  label: string;
  wrong?: boolean;
  min?: number | undefined;
  max?: number | undefined;
  suffix?: string | undefined;
}>();
const value = defineModel<unknown>({ required: true });

const { t } = useI18n();
const rules = useRuleEditor();
const bounds = computed(() => (isRange(value.value) ? value.value.between : undefined));
const labels = computed(() => [t('editor.from', { name: props.label }), t('editor.to', { name: props.label })]);

function toggle(): void {
  value.value = bounds.value ? bounds.value[0] : { between: [value.value, value.value] };
}
function setBound(index: number, bound: unknown): void {
  if (bounds.value) value.value = { between: bounds.value.map((other, at) => (at === index ? bound : other)) };
}
</script>

<template>
  <div class="drawn">
    <div class="values">
      <template v-for="(bound, index) in bounds ?? [value]" :key="bounds ? index : 'one'">
        <DurationInput
          v-if="of === 'duration'"
          :model-value="bound"
          :label="bounds ? labels[index]! : label"
          :wrong="wrong ?? false"
          @update:model-value="(next) => (bounds ? setBound(index, next) : (value = next))"
        />
        <NumberInput
          v-else
          :model-value="bound"
          :label="bounds ? labels[index]! : label"
          :min="min"
          :max="max"
          :suffix="suffix"
          :wrong="wrong ?? false"
          @update:model-value="(next) => (bounds ? setBound(index, next) : (value = next))"
        />
      </template>
    </div>
    <v-btn
      :icon="icons.draw"
      :aria-label="t('editor.draw')"
      :aria-pressed="bounds !== undefined"
      :disabled="rules.locked"
      :class="{ on: bounds }"
      size="44"
      @click="toggle"
    />
  </div>
</template>

<style scoped>
.drawn {
  display: flex;
  flex: 1 1 100%;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
}

.values {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.on {
  background: rgb(var(--v-theme-selected)) !important;
  color: rgb(var(--v-theme-accent)) !important;
}
</style>
