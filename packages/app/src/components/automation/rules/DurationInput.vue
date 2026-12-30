<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { parseDuration, unitOf, UNITS, writeDuration, type Unit } from '../../../automations/duration.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import NumberInput from './NumberInput.vue';

/** A duration, as a number and its unit. What is not touched stays as it was written. */
defineProps<{ label: string; wrong?: boolean; id?: string }>();
const duration = defineModel<unknown>({ required: true });

const { t } = useI18n();
const rules = useRuleEditor();
const ms = computed(() => parseDuration(duration.value) ?? 0);
const unit = ref<Unit>(unitOf(ms.value));
const count = computed(() => Number((ms.value / UNITS[unit.value]).toFixed(6)));

/** The last one written here, whose unit was chosen. */
let own: unknown;
watch(duration, (value) => {
  if (value !== own) unit.value = unitOf(ms.value);
});

function write(value: number): void {
  own = writeDuration(value * UNITS[unit.value]);
  duration.value = own;
}
function choose(next: Unit): void {
  const kept = count.value;
  unit.value = next;
  write(kept);
}
</script>

<template>
  <div class="duration">
    <NumberInput :id="id" :model-value="count" :label="label" :min="0" :wrong="wrong ?? false" @update:model-value="(value) => write(Number(value))" />
    <v-select
      :model-value="unit"
      :items="Object.keys(UNITS)"
      :aria-label="t('editor.unit', { name: label })"
      :disabled="rules.locked"
      hide-details
      class="unit"
      @update:model-value="choose"
    />
  </div>
</template>

<style scoped>
.duration {
  display: flex;
  flex: 1 1 190px;
  gap: 8px;
  min-width: 0;
}

.unit {
  flex: 0 1 92px;
  min-width: 80px;
}
</style>
