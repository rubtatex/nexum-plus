<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useFormat } from '../../composables/format.ts';
import { useLimitCaption } from '../../composables/limit-caption.ts';
import type { CeilingSource } from '../../devices/access.ts';
import { bound, decimalsOf, restOf, type NumericCapability } from '../../devices/capabilities.ts';

/** A setting or a position: a horizontal slider, bounded by the limit in force. */
const props = defineProps<{
  capability: NumericCapability;
  value: number | null;
  target: number | undefined;
  limit: number;
  limitFrom: CeilingSource;
  disabled: boolean;
}>();
/** `change` for each new value, then `release` once the gesture is over. */
const emit = defineEmits<{ change: [value: number]; release: [value: number] }>();

const { t } = useI18n();
const caption = useLimitCaption();
const format = useFormat();
const id = useId();
const dragged = ref<number>();

const shown = computed(() => dragged.value ?? props.target ?? props.value);
const base = computed(() => shown.value ?? restOf(props.capability));
const lowest = computed(() => bound(props.capability, props.capability.min, props.limit));
const highest = computed(() => bound(props.capability, props.capability.max, props.limit));
const decimals = computed(() => decimalsOf(props.capability));
const label = computed(() => caption(props.capability, props.limit, props.limitFrom));

watch(
  () => props.disabled,
  () => (dragged.value = undefined),
);

function onInput(event: Event): void {
  const next = bound(props.capability, Number((event.target as HTMLInputElement).value), props.limit);
  if (next === base.value) return;
  dragged.value = next;
  emit('change', next);
}

function onRelease(): void {
  const value = dragged.value;
  dragged.value = undefined;
  if (value !== undefined) emit('release', value);
}

function step(count: number): void {
  const next = bound(props.capability, base.value + count * props.capability.step, props.limit);
  if (next === base.value) return;
  emit('change', next);
  emit('release', next);
}
</script>

<template>
  <div>
    <div class="head">
      <label :for="id" class="muted">{{ label }}</label>
      <span class="number">{{ shown === null ? '–' : format.quantity(shown, capability.unit, decimals) }}</span>
    </div>
    <div class="body">
      <v-btn
        :icon="icons.decrease"
        :disabled="disabled || base <= lowest"
        :aria-label="t('device.decrease', { name: capability.name })"
        size="44"
        @click="step(-1)"
      />
      <input
        :id="id"
        type="range"
        class="range"
        :min="lowest"
        :max="highest"
        :step="capability.step"
        :value="base"
        :disabled="disabled"
        :aria-valuetext="shown === null ? '–' : format.quantity(shown, capability.unit, decimals)"
        @input="onInput"
        @change="onRelease"
      />
      <v-btn
        :icon="icons.increase"
        :disabled="disabled || base >= highest"
        :aria-label="t('device.increase', { name: capability.name })"
        size="44"
        @click="step(1)"
      />
    </div>
  </div>
</template>

<style scoped>
.head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.number {
  font-size: 19px;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  white-space: nowrap;
}

.body {
  display: flex;
  align-items: center;
  gap: 10px;
}

.range {
  flex: 1;
  min-width: 0;
  height: 44px;
  margin: 0;
  accent-color: rgb(var(--v-theme-primary));
}
</style>
