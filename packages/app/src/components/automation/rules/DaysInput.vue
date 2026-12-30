<script setup lang="ts">
import type { Day } from '@nexumplus/core/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRuleEditor } from '../../../composables/rule-editor.ts';

/** Days of the week. The last one can only be taken away with the field. */
const days = defineModel<unknown>({ required: true });

const DAYS: readonly Day[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const { t } = useI18n();
const rules = useRuleEditor();
const chosen = computed(() => (Array.isArray(days.value) ? (days.value as unknown[]) : []));

function toggle(day: Day): void {
  const next = chosen.value.includes(day) ? chosen.value.filter((other) => other !== day) : DAYS.filter((other) => other === day || chosen.value.includes(other));
  if (next.length > 0) days.value = next;
}
</script>

<template>
  <button
    v-for="day in DAYS"
    :key="day"
    type="button"
    class="day"
    :class="{ 'day--on': chosen.includes(day) }"
    :aria-pressed="chosen.includes(day)"
    :disabled="rules.locked"
    @click="toggle(day)"
  >
    {{ t(`editor.dayNames.${day}`) }}
  </button>
</template>

<style scoped>
.day {
  min-width: 44px;
  min-height: 44px;
  border: 0;
  border-radius: 10px;
  background: rgb(var(--v-theme-raised));
  color: rgb(var(--v-theme-on-raised));
}

.day--on {
  background: rgb(var(--v-theme-selected));
  color: rgb(var(--v-theme-accent));
  font-weight: 700;
}
</style>
