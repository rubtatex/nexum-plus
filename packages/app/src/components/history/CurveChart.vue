<script setup lang="ts">
import type { HistoryPoints } from '@nexumplus/core/api-types';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useFormat } from '../../composables/format.ts';
import { drawCurve, pointAt, summaryOf, toScale, toSegments, toTicks, xOf, yOf, type Frame } from '../../history/curve.ts';

/** A curve over time: the mean as a line, from the lowest to the highest as a band, and nothing where nobody knew. */
const props = defineProps<{
  answer: HistoryPoints;
  /** What was asked for, in milliseconds. */
  from: number;
  to: number;
  name: string;
  /** Of the whole, in pixels. */
  width: number;
}>();

const HEIGHT = 200;
const BOTTOM = 24;
const TOP = 10;
/** About what a character of a label takes. */
const CHARACTER = 7;
const TICK_WIDTH = 76;

const { t } = useI18n();
const format = useFormat();

const series = computed(() => props.answer.series);
const isToggle = computed(() => series.value.kind === 'toggle');
/** A switch was on for a part of the time. */
function say(value: number): string {
  if (!isToggle.value) return format.quantity(value, series.value.unit ?? undefined);
  if (value <= 0 || value >= 1) return value > 0 ? t('device.on') : t('device.off');
  return `${t('device.on')} ${format.percent(value * 100)}`;
}

const segments = computed(() => toSegments(props.answer.points, props.answer.stepMs, props.from, props.to));
const points = computed(() => segments.value.flat());
const summary = computed(() => summaryOf(points.value));
const scale = computed(() => toScale(series.value, segments.value));
const values = computed(() => scale.value.ticks.map((value) => ({ value, text: say(value) })));

const left = computed(() => Math.min(96, Math.max(...values.value.map(({ text }) => text.length)) * CHARACTER + 10));
const frame = computed<Frame>(() => ({
  from: props.from,
  to: props.to,
  scale: scale.value,
  width: Math.max(1, props.width - left.value - 4),
  height: HEIGHT - TOP - BOTTOM,
}));
const drawn = computed(() => drawCurve(segments.value, frame.value, isToggle.value));
const times = computed(() =>
  toTicks(props.from, props.to, Math.floor(frame.value.width / TICK_WIDTH))
    .map(({ at, isDay }) => ({ at, x: xOf(at, frame.value), text: isDay ? format.shortDay(new Date(at).toISOString()) : format.hour(new Date(at).toISOString()) }))
    .filter(({ x }) => x >= 18 && x <= frame.value.width - 18),
);

// --- The value under the pointer or the finger

/** A time, so that it stays there when the curve goes on. */
const pointed = ref<number>();
const isPointed = computed(() => pointed.value !== undefined && pointed.value >= props.from && pointed.value <= props.to);
const point = computed(() => (isPointed.value ? pointAt(points.value, pointed.value!) : undefined));
const cursor = computed(() => (isPointed.value ? xOf(point.value ? (point.value.start + point.value.end) / 2 : pointed.value!, frame.value) : undefined));
const reading = computed(() => {
  if (!isPointed.value) return undefined;
  const found = point.value;
  const time = format.dateTime(new Date(found?.start ?? pointed.value!).toISOString());
  if (!found) return { time, value: t('history.noValue'), spread: undefined };
  const spread = found.lowest === found.highest || isToggle.value ? undefined : t('editor.said.range', { from: say(found.lowest), to: say(found.highest) });
  return { time, value: say(found.mean), spread };
});
const text = computed(() => (reading.value ? [reading.value.time, reading.value.value, reading.value.spread].filter(Boolean).join(', ') : ''));

const plot = ref<HTMLElement>();
function onPointer(event: PointerEvent): void {
  const box = plot.value?.getBoundingClientRect();
  if (!box) return;
  const share = (event.clientX - box.left - left.value) / frame.value.width;
  pointed.value = props.from + Math.min(1, Math.max(0, share)) * (props.to - props.from);
}
/** A finger that lifts leaves what it read. */
function onLeave(event: PointerEvent): void {
  if (event.pointerType === 'mouse') pointed.value = undefined;
}

const KEYS: Record<string, number> = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageUp: 10, PageDown: -10 };
function onKeydown(event: KeyboardEvent): void {
  const { from, to, answer } = props;
  const last = to - 1;
  const count = KEYS[event.key];
  if (count !== undefined) pointed.value = Math.min(last, Math.max(from, (pointed.value ?? to) + count * answer.stepMs));
  else if (event.key === 'Home') pointed.value = from;
  else if (event.key === 'End') pointed.value = last;
  else if (event.key === 'Escape' && pointed.value !== undefined) pointed.value = undefined;
  else return;
  event.preventDefault();
}
</script>

<template>
  <div>
    <p class="reading" aria-hidden="true">
      <template v-if="reading">
        <strong>{{ reading.value }}</strong>
        <span v-if="reading.spread" class="muted">{{ reading.spread }}</span>
        <span class="muted">{{ reading.time }}</span>
      </template>
    </p>
    <div
      ref="plot"
      class="plot"
      role="slider"
      tabindex="0"
      :aria-label="name"
      :aria-valuemin="from"
      :aria-valuemax="to"
      :aria-valuenow="pointed ?? to"
      :aria-valuetext="text || (summary ? say(summary.last) : t('history.empty'))"
      @pointerdown="onPointer"
      @pointermove="onPointer"
      @pointerleave="onLeave"
      @keydown="onKeydown"
    >
      <svg :width="width" :height="HEIGHT" :viewBox="`0 0 ${width} ${HEIGHT}`" aria-hidden="true">
        <g :transform="`translate(0 ${TOP})`">
          <g v-for="{ value, text: label } in values" :key="value">
            <line :x1="left" :x2="left + frame.width" :y1="yOf(value, frame)" :y2="yOf(value, frame)" class="grid" />
            <text :x="left - 8" :y="yOf(value, frame)" dy="0.35em" text-anchor="end">{{ label }}</text>
          </g>
          <g :transform="`translate(${left} 0)`">
            <text v-for="{ at, x, text: label } in times" :key="at" :x="x" :y="frame.height + 18" text-anchor="middle">{{ label }}</text>
            <path :d="drawn.band" class="band" />
            <path :d="drawn.line" class="line" />
            <g v-if="cursor !== undefined">
              <line :x1="cursor" :x2="cursor" y1="0" :y2="frame.height" class="cursor" />
              <circle v-if="point" :cx="cursor" :cy="yOf(point.mean, frame)" r="5" class="dot" />
            </g>
          </g>
        </g>
      </svg>
      <span v-if="!summary" class="nothing text-secondary">{{ t('history.empty') }}</span>
    </div>
    <dl v-if="summary" class="summary">
      <div v-for="[label, value] in [['lowest', summary.lowest], ['highest', summary.highest], ['last', summary.last]] as const" :key="label">
        <dt class="muted">{{ t(`history.${label}`) }}</dt>
        <dd>{{ say(value) }}</dd>
      </div>
    </dl>
  </div>
</template>

<style scoped>
/* Always there, so that nothing moves under the finger. */
.reading {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 10px;
  min-height: 24px;
  margin: 0;
  font-variant-numeric: tabular-nums;
}

.plot {
  position: relative;
  border-radius: 6px;
  cursor: crosshair;
  /* The page still scrolls up and down from here. */
  touch-action: pan-y;
}

svg {
  display: block;
}

text {
  fill: rgb(var(--v-theme-muted));
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.grid {
  stroke: rgb(var(--v-theme-surface-variant));
  stroke-width: 1;
  shape-rendering: crispedges;
}

.band {
  fill: rgb(var(--v-theme-accent));
  opacity: 0.22;
}

.line {
  fill: none;
  stroke: rgb(var(--v-theme-accent));
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 2;
}

.cursor {
  stroke: rgb(var(--v-theme-muted));
  stroke-width: 1;
}

.dot {
  fill: rgb(var(--v-theme-accent));
  stroke: rgb(var(--v-theme-surface));
  stroke-width: 2;
}

.nothing {
  position: absolute;
  top: 40%;
  right: 0;
  left: 0;
  text-align: center;
  pointer-events: none;
}

.summary {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 24px;
  margin: 8px 0 0;
}

dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}
</style>
