<script setup lang="ts">
import type { Capability } from '@nexumplus/core/api-types';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useFormat } from '../../composables/format.ts';
import { useLimitCaption } from '../../composables/limit-caption.ts';
import type { CeilingSource } from '../../devices/access.ts';
import { bound, decimalsOf, restOf } from '../../devices/capabilities.ts';

/**
 * An intensity, drawn as in the design. The number and the fill are what the device has; a line shows
 * what was asked while it rises. The bar is dragged relatively: touching it changes nothing.
 */
const props = defineProps<{
  capability: Extract<Capability, { kind: 'level' }>;
  value: number | null;
  target: number | undefined;
  limit: number;
  limitFrom: CeilingSource;
  /** Nobody can drive it at the moment. */
  disabled: boolean;
  /** The caller may not: its value is still shown as it is. */
  refused: boolean;
}>();
/** `change` for each new value, then `release` once the gesture is over. */
const emit = defineEmits<{ change: [value: number]; release: [value: number] }>();

const { t } = useI18n();
const limitCaption = useLimitCaption();
const format = useFormat();
const bar = ref<HTMLElement>();
const drag = ref<{ pointer: number; y: number; from: number; value: number }>();

const base = computed(() => props.target ?? props.value ?? restOf(props.capability));
const shown = computed(() => drag.value?.value ?? props.value);
const aim = computed(() => (drag.value || props.target === props.value ? undefined : props.target));
const isLimited = computed(() => props.limit < props.capability.max);

const decimals = computed(() => decimalsOf(props.capability));
const text = (value: number) => format.quantity(value, undefined, decimals.value);
const caption = computed(() => limitCaption(props.capability, props.limit, props.limitFrom));
const inactive = computed(() => props.disabled || props.refused);

const percent = (value: number): number => {
  const { min, max } = props.capability;
  return (Math.min(Math.max((value - min) / (max - min), 0), 1)) * 100;
};
const fill = computed(() => {
  const rest = percent(restOf(props.capability));
  const at = percent(shown.value ?? restOf(props.capability));
  return { bottom: `${Math.min(rest, at)}%`, height: `${Math.abs(at - rest)}%` };
});
const limitLines = computed(() => {
  if (!isLimited.value) return [];
  const { min } = props.capability;
  return [props.limit, ...(min < 0 && -props.limit > min ? [-props.limit] : [])].map(percent);
});

// Whatever takes control away ends the gesture: it must not go on once control is back.
watch(inactive, () => (drag.value = undefined));

function step(count: number): void {
  const { capability, limit } = props;
  const next = bound(capability, base.value + count * capability.step, limit);
  if (next === base.value) return;
  emit('change', next);
  emit('release', next);
}

function onPointerDown(event: PointerEvent): void {
  if (inactive.value || event.button !== 0) return;
  bar.value?.setPointerCapture(event.pointerId);
  drag.value = { pointer: event.pointerId, y: event.clientY, from: base.value, value: base.value };
}

function onPointerMove(event: PointerEvent): void {
  const current = drag.value;
  if (!current || !bar.value || current.pointer !== event.pointerId) return;
  const { capability, limit } = props;
  const { min, max } = capability;
  const moved = ((current.y - event.clientY) / bar.value.clientHeight) * (max - min);
  const next = bound(capability, current.from + moved, limit);
  if (next === current.value) return;
  current.value = next;
  emit('change', next);
}

function onPointerEnd(event: PointerEvent): void {
  const current = drag.value;
  if (!current || current.pointer !== event.pointerId) return;
  drag.value = undefined;
  if (current.value !== current.from) emit('release', current.value);
}

const KEYS: Record<string, number> = {
  ArrowUp: 1,
  ArrowRight: 1,
  ArrowDown: -1,
  ArrowLeft: -1,
  PageUp: 10,
  PageDown: -10,
};
function onKeydown(event: KeyboardEvent): void {
  if (inactive.value) return;
  const count = KEYS[event.key];
  if (count !== undefined) step(count);
  else if (event.key === 'Home') {
    const rest = restOf(props.capability);
    emit('change', rest);
    emit('release', rest);
  } else return;
  event.preventDefault();
}
</script>

<template>
  <div class="level" :class="{ 'level--off': disabled }">
    <div class="level__body">
      <div
        ref="bar"
        class="bar"
        :class="{ 'bar--live': !inactive }"
        :role="refused ? 'meter' : 'slider'"
        :tabindex="inactive ? undefined : 0"
        aria-orientation="vertical"
        :aria-label="capability.name"
        :aria-valuemin="capability.min"
        :aria-valuemax="capability.max"
        :aria-valuenow="shown ?? undefined"
        :aria-valuetext="shown === null ? '–' : format.quantity(shown, capability.unit, decimals)"
        :aria-disabled="disabled || undefined"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerEnd"
        @pointercancel="onPointerEnd"
        @keydown="onKeydown"
      >
        <div class="bar__fill" :style="fill" />
        <div v-for="at in limitLines" :key="at" class="bar__limit" :style="{ bottom: `${at}%` }" />
        <div v-if="aim !== undefined" class="bar__aim" :style="{ bottom: `${percent(aim)}%` }" />
      </div>
      <div class="side">
        <v-btn
          :icon="icons.increase"
          :disabled="inactive || base >= limit"
          :aria-label="t('device.increase', { name: capability.name })"
          size="44"
          @click="step(1)"
        />
        <div class="number">
          <div class="number__value" :class="{ 'number__value--long': shown !== null && text(shown).length > 3 }">
            {{ shown === null ? '–' : text(shown) }}<small v-if="capability.unit">{{ capability.unit }}</small>
          </div>
          <div v-if="aim !== undefined" class="number__aim">
            <v-icon :icon="icons.target" size="10" />{{ text(aim) }}
          </div>
        </div>
        <v-btn
          :icon="icons.decrease"
          :disabled="inactive || base <= bound(capability, capability.min, limit)"
          :aria-label="t('device.decrease', { name: capability.name })"
          size="44"
          @click="step(-1)"
        />
      </div>
    </div>
    <div class="muted caption">{{ caption }}</div>
    <slot />
  </div>
</template>

<style scoped>
.level {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  /* That of the bar and its buttons: two fit side by side in a card, whatever the text says. */
  width: 122px;
}

.level__body {
  display: flex;
  align-items: stretch;
  gap: 10px;
}

.bar {
  position: relative;
  width: 48px;
  height: 144px;
  overflow: hidden;
  border-radius: 10px;
  background: rgb(var(--v-theme-raised));
}

.bar--live {
  cursor: ns-resize;
  touch-action: none;
}

.bar__fill,
.bar__limit,
.bar__aim {
  position: absolute;
  right: 0;
  left: 0;
}

.bar__fill {
  background: rgb(var(--v-theme-primary));
}

.level--off .bar__fill {
  opacity: 0.4;
}

.bar__limit,
.bar__aim {
  height: 2px;
  transform: translateY(50%);
}

.bar__limit {
  background: rgb(var(--v-theme-warning));
}

.bar__aim {
  background: rgb(var(--v-theme-on-surface));
}

.side {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-around;
  width: 64px;
}

.number {
  position: relative;
  text-align: center;
}

.number__value {
  font-size: 27px;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
}

.number__value--long {
  font-size: 21px;
}

.number__value small {
  margin-left: 1px;
  color: rgb(var(--v-theme-muted));
  font-size: 13px;
  font-weight: 400;
}

/* Out of the flow: the buttons must not move under the finger. */
.number__aim {
  position: absolute;
  top: 100%;
  right: 0;
  left: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}

.caption {
  overflow-wrap: anywhere;
  text-align: center;
}
</style>
