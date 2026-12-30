<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { useDisplay } from 'vuetify';
import { icons } from '../brand/icons.ts';
import CountMark from '../components/CountMark.vue';
import LogFilters from '../components/history/LogFilters.vue';
import LogRow from '../components/history/LogRow.vue';
import RecordingState from '../components/history/RecordingState.vue';
import { useErrorText } from '../composables/action.ts';
import { useFormat } from '../composables/format.ts';
import { useLogFeed, useRecording } from '../composables/log-feed.ts';
import { useOnScreen } from '../composables/on-screen.ts';
import { countFilters, readFilter, writeFilter, type LogFilter } from '../history/filters.ts';
import { byDay } from '../history/lines.ts';

const { t } = useI18n();
const { mobile } = useDisplay();
const route = useRoute();
const router = useRouter();
const format = useFormat();
const errorText = useErrorText();

/** The address holds it, so that it can be sent and survives a reload. */
let last: LogFilter = {};
const filter = computed(() => (route.name === 'log' ? (last = readFilter(route.query)) : last));
const setFilter = (next: LogFilter) => void router.replace({ name: 'log', query: writeFilter(next) });
const count = computed(() => countFilters(filter.value));

const feed = useLogFeed(() => filter.value);
const { problem } = useRecording();
const days = computed(() => byDay(feed.lines));

const isUnfolded = ref(false);
const isFiltering = computed(() => !mobile.value || isUnfolded.value);
/** Said by the state of the recording already. */
const error = computed(() => {
  if (!feed.error || (feed.error.code === 'history_unavailable' && problem.value !== undefined)) return undefined;
  return errorText(feed.error);
});

const top = useTemplateRef<HTMLElement>('top');
// Above the screen, not below it.
useOnScreen(
  () => top.value,
  (isThere, { boundingClientRect }) => feed.setReading(!isThere && boundingClientRect.top < 0),
);
async function goToTop(): Promise<void> {
  feed.setReading(false);
  await nextTick();
  scrollTo({ top: 0 });
}
</script>

<template>
  <div class="page">
    <RecordingState linked />

    <v-btn v-if="mobile" :prepend-icon="icons.filter" :aria-expanded="isUnfolded" aria-controls="log-filters" class="align-self-start" @click="isUnfolded = !isUnfolded">
      {{ t('log.filters') }}<CountMark :count="count" :label="t('log.filterCount', count)" class="ms-2" />
    </v-btn>
    <LogFilters v-if="isFiltering" id="log-filters" :filter="filter" :lines="feed.all" @change="setFilter" />

    <v-alert v-if="error" type="error" class="alert">
      <div class="error">
        <span>{{ error }}</span>
        <v-btn color="surface-variant" :loading="feed.isLoading" @click="feed.load()">{{ t('common.retry') }}</v-btn>
      </div>
    </v-alert>

    <div ref="top" class="top" />
    <div class="days" :class="{ 'days--old': feed.isLoading && feed.isReady && !feed.error }" :aria-busy="feed.isLoading">
      <section v-for="{ key, at, lines } in days" :key="key" class="day">
        <h2 class="day__name">{{ format.day(at) }}</h2>
        <ol class="lines">
          <LogRow v-for="line in lines" :key="line.id" :line="line" />
        </ol>
      </section>
      <div v-if="feed.isReady && feed.lines.length === 0 && !feed.error" class="empty">
        <p class="ma-0 text-secondary">{{ count > 0 ? t('log.noMatch') : t('log.empty') }}</p>
        <v-btn v-if="count > 0" @click="setFilter({})">{{ t('log.clear') }}</v-btn>
      </div>
      <v-progress-circular v-else-if="!feed.isReady && feed.isLoading" indeterminate :aria-label="t('$vuetify.loading')" />
      <v-btn v-if="feed.next !== null" :loading="feed.isLoadingMore" class="align-self-center" @click="feed.loadMore">{{ t('log.more') }}</v-btn>
    </div>

    <div class="fresh" role="status">
      <v-btn v-if="feed.fresh > 0" color="primary" :prepend-icon="icons.up" elevation="4" @click="goToTop">{{ t('log.fresh', feed.fresh) }}</v-btn>
    </div>
  </div>
</template>

<style scoped>
.page,
.days {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.days {
  gap: 22px;
}

/* Of the former filters, until the answer. */
.days--old {
  opacity: 0.6;
}

.top {
  height: 1px;
  margin-bottom: -17px;
}

.alert {
  flex: none;
}

.error,
.empty {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.empty {
  justify-content: flex-start;
}

/* Days out of the screen cost nothing, however many were read. */
.day {
  content-visibility: auto;
  contain-intrinsic-size: auto 600px;
}

.day__name {
  margin: 0 0 8px;
  font-size: 15px;
  font-weight: 700;
}

.day__name::first-letter {
  text-transform: uppercase;
}

.lines {
  margin: 0;
  padding: 0;
  border-radius: 12px;
  background: rgb(var(--v-theme-surface));
  list-style: none;
}

.fresh {
  position: fixed;
  z-index: 2;
  right: 0;
  bottom: calc(var(--v-layout-bottom, 0px) + 14px);
  left: var(--v-layout-left, 0px);
  display: flex;
  justify-content: center;
  pointer-events: none;
}

.fresh > * {
  pointer-events: auto;
}
</style>
