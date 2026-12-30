<script setup lang="ts">
import type { LogLine } from '@nexumplus/core/api-types';
import { onScopeDispose, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { ApiError } from '../../api/client.ts';
import { icons } from '../../brand/icons.ts';
import { useErrorText } from '../../composables/action.ts';
import { useFormat } from '../../composables/format.ts';
import { useLineText } from '../../composables/line-text.ts';
import { useRuleText } from '../../composables/rule-text.ts';
import { toRuns, type Run } from '../../history/lines.ts';
import { useSessionStore } from '../../stores/session.ts';
import CardFrame from '../cards/CardFrame.vue';
import AuthorMark from './AuthorMark.vue';

/** The last runs of an automation, from the log. Read again when one starts or ends. */
const props = defineProps<{
  id: string;
  isRunning: boolean;
  /** Changes with each run. */
  startedAt: string | null;
}>();

const RUNS = 5;
/** A start and an end each, and those of the one that begins as another ends. */
const LINES = 2 * RUNS + 2;

const { t } = useI18n();
const { api } = useSessionStore();
const format = useFormat();
const errorText = useErrorText();
const rules = useRuleText();
const { authorOf, reason } = useLineText();

const runs = shallowRef<Run[]>();
const error = ref<string>();

let requests = 0;
async function load(): Promise<void> {
  const request = (requests += 1);
  try {
    const { lines, next } = await api.log.read({ automation: props.id, kind: ['automation_started', 'automation_ended'], limit: LINES });
    if (request !== requests) return;
    const found = toRuns(lines);
    // The start of the oldest may be on the next page.
    if (next !== null && found.at(-1)?.started === undefined) found.pop();
    runs.value = found.slice(0, RUNS);
    error.value = undefined;
  } catch (caught) {
    if (!(caught instanceof ApiError)) throw caught;
    if (request === requests) error.value = errorText(caught);
  }
}
onScopeDispose(() => (requests += 1));
watch(
  () => props.id,
  () => (runs.value = undefined),
);
watch([() => props.id, () => props.isRunning, () => props.startedAt], load, { immediate: true });

const isGoingOn = (run: Run, index: number) => index === 0 && props.isRunning && run.ended === undefined;

function resultOf(run: Run, index: number): string {
  if (isGoingOn(run, index)) return t('automations.running');
  const { outcome = null, code = null } = run.ended ?? {};
  if (!run.ended || outcome === null) return t('log.endUnknown');
  const result = t(`automations.results.${outcome}`);
  return code === null ? result : `${result}, ${reason(code, true)}`;
}
const lengthOf = ({ started, ended }: Run): string | undefined =>
  started && ended ? rules.duration(Math.max(0, Date.parse(ended.at) - Date.parse(started.at))) : undefined;
const author = (line: LogLine | undefined) => line && authorOf(line);
</script>

<template>
  <CardFrame :title="t('log.runs')">
    <v-alert v-if="error" type="error" :text="error" />
    <p v-else-if="runs?.length === 0" class="ma-0 text-secondary">{{ t('log.empty') }}</p>
    <ol v-if="runs && runs.length > 0" class="runs">
      <li v-for="(run, index) in runs" :key="run.id">
        <div>{{ format.dateTime((run.started ?? run.ended)!.at) }}</div>
        <div class="muted metas">
          <span :class="{ 'text-accent font-weight-bold': isGoingOn(run, index), 'text-warning font-weight-bold': run.ended?.outcome === 'failed' }">{{ resultOf(run, index) }}</span>
          <span v-if="lengthOf(run)">{{ lengthOf(run) }}</span>
          <AuthorMark v-if="author(run.started)" :author="author(run.started)!" />
        </div>
      </li>
    </ol>
    <v-btn :prepend-icon="icons.log" :to="{ name: 'log', query: { automation: id } }" class="align-self-start">{{ t('log.ofAutomation') }}</v-btn>
  </CardFrame>
</template>

<style scoped>
.runs {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-wrap: anywhere;
}

.metas {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
}
</style>
