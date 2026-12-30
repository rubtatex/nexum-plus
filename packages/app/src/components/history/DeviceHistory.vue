<script setup lang="ts">
import type { Device, HistoryPoints, HistorySeries } from '@nexumplus/core/api-types';
import { computed, onScopeDispose, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { ApiError } from '../../api/client.ts';
import { serverClock } from '../../api/server-clock.ts';
import { icons } from '../../brand/icons.ts';
import { useErrorText } from '../../composables/action.ts';
import { useOnScreen, usePageVisible } from '../../composables/on-screen.ts';
import { CURVE_PERIODS, pointsFor, type CurvePeriod } from '../../history/curve.ts';
import { useSessionStore } from '../../stores/session.ts';
import CardFrame from '../cards/CardFrame.vue';
import CurveChart from './CurveChart.vue';

/** The curves of a device, one at a time. Asks for nothing before it is on screen. */
const props = defineProps<{ device: Device }>();

/** How often a curve that is looked at goes on, at most. */
const REFRESH_MS = 30_000;

const { t } = useI18n();
const { api } = useSessionStore();
const errorText = useErrorText();

const body = useTemplateRef<HTMLElement>('body');
const width = ref(0);
watch(
  body,
  (element, _before, onCleanup) => {
    if (!element) return;
    width.value = element.clientWidth;
    const observer = new ResizeObserver(() => (width.value = element.clientWidth));
    observer.observe(element);
    onCleanup(() => observer.disconnect());
  },
  { immediate: true, flush: 'post' },
);

const isOnScreen = ref(false);
useOnScreen(
  () => body.value,
  (isThere) => (isOnScreen.value = isThere),
);
const isPageVisible = usePageVisible();
const isSeen = computed(() => isOnScreen.value && isPageVisible.value);

const list = shallowRef<HistorySeries[]>();
const error = shallowRef<ApiError>();
const chosen = ref<string>();
const period = ref<CurvePeriod>('24h');
const periods = Object.keys(CURVE_PERIODS) as CurvePeriod[];
const idOf = ({ source, key }: Pick<HistorySeries, 'source' | 'key'>) => `${source} ${key}`;

/** What it drives first, as it describes itself. What it no longer has comes last. */
const curves = computed(() => {
  const { attributes, capabilities } = props.device;
  const names = new Map([
    ...capabilities.map(({ key, name, group }) => [idOf({ source: 'capability', key }), group ? `${group}, ${name}` : name] as const),
    ...attributes.map(({ key, name }) => [idOf({ source: 'attribute', key }), name] as const),
  ]);
  const order = [...names.keys()];
  const placeOf = (id: string) => (names.has(id) ? order.indexOf(id) : order.length);
  return (list.value ?? [])
    .map((series) => ({ series, value: idOf(series), title: names.get(idOf(series)) ?? series.name }))
    .sort((a, b) => placeOf(a.value) - placeOf(b.value));
});
const curve = computed(() => curves.value.find(({ value }) => value === chosen.value) ?? curves.value[0]);

const shown = shallowRef<{ id: string; answer: HistoryPoints; from: number; to: number }>();
const isLoading = ref(false);
/** On the clock of `performance.now()`. */
let readAt = -Infinity;

let requests = 0;
async function load(): Promise<void> {
  const request = (requests += 1);
  isLoading.value = true;
  try {
    if (!list.value) {
      const found = await api.history.series(props.device.id);
      if (request !== requests) return;
      list.value = found;
    }
    const wanted = curve.value;
    if (wanted) {
      const { device, source, key } = wanted.series;
      const to = serverClock.now();
      const from = to - CURVE_PERIODS[period.value];
      const answer = await api.history.points({
        device,
        source,
        key,
        from: new Date(from).toISOString(),
        to: new Date(to).toISOString(),
        points: pointsFor(width.value),
      });
      if (request !== requests) return;
      shown.value = { id: wanted.value, answer, from, to };
    }
    error.value = undefined;
    readAt = performance.now();
  } catch (caught) {
    if (!(caught instanceof ApiError)) throw caught;
    if (request !== requests) return;
    error.value = caught;
    // The list is not what it was.
    if (caught.code === 'unknown_series') list.value = undefined;
  } finally {
    if (request === requests) isLoading.value = false;
  }
}
onScopeDispose(() => (requests += 1));

watch([chosen, period, () => pointsFor(width.value)], () => {
  readAt = -Infinity;
  if (isSeen.value) void load();
});
watch(isSeen, (seen, _before, onCleanup) => {
  if (!seen) return;
  const every = Math.max(REFRESH_MS, shown.value?.answer.stepMs ?? 0);
  if (performance.now() - readAt >= every) void load();
  const timer = setInterval(() => {
    // An empty list may have its first curve by then.
    if (curves.value.length === 0) list.value = undefined;
    if (!isLoading.value && performance.now() - readAt >= Math.max(REFRESH_MS, shown.value?.answer.stepMs ?? 0)) void load();
  }, REFRESH_MS);
  onCleanup(() => clearInterval(timer));
});
</script>

<template>
  <CardFrame :label="t('history.title')">
    <div class="head">
      <h2 class="card-title">{{ t('history.title') }}</h2>
      <v-btn :prepend-icon="icons.log" :to="{ name: 'log', query: { device: device.id } }">{{ t('log.ofDevice') }}</v-btn>
    </div>
    <div v-if="curves.length > 0" class="choices">
      <v-select
        :model-value="curve?.value"
        :items="curves"
        :aria-label="t('history.curve')"
        class="choice"
        hide-details
        @update:model-value="(id: string) => (chosen = id)"
      />
      <div class="periods" role="group" :aria-label="t('history.period')">
        <v-btn
          v-for="name in periods"
          :key="name"
          :color="period === name ? 'selected' : 'raised'"
          :class="{ 'text-accent': period === name }"
          :aria-pressed="period === name"
          min-width="0"
          class="px-3"
          @click="period = name"
        >
          {{ t(`history.periods.${name}`) }}
        </v-btn>
      </div>
    </div>
    <v-alert v-if="error" type="error" class="alert">
      <div class="head">
        <span>{{ errorText(error) }}</span>
        <v-btn color="surface-variant" :loading="isLoading" @click="load">{{ t('common.retry') }}</v-btn>
      </div>
    </v-alert>
    <div ref="body" class="body" :class="{ 'body--waiting': !shown && !list }" :aria-busy="isLoading">
      <p v-if="list?.length === 0" class="ma-0 text-secondary">{{ t('history.empty') }}</p>
      <CurveChart v-else-if="shown && width > 0" :key="shown.id" :answer="shown.answer" :from="shown.from" :to="shown.to" :name="curves.find(({ value }) => value === shown!.id)?.title ?? shown.answer.series.name" :width="width" />
    </div>
  </CardFrame>
</template>

<style scoped>
.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.choices,
.periods {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.periods {
  gap: 6px;
}

.choice {
  flex: 1 1 220px;
}

.alert {
  flex: none;
}

/* As high as what comes. */
.body {
  min-width: 0;
  min-height: 24px;
}

.body--waiting {
  min-height: 280px;
}
</style>
