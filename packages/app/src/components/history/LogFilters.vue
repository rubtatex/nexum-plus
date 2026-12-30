<script setup lang="ts">
import type { LogLine } from '@nexumplus/core/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { toLocalTime } from '../../access/grant.ts';
import { useLogChoices } from '../../composables/log-choices.ts';
import { OUTCOMES, PERIODS, countFilters, type KindChoice, type LogFilter, type OutcomeChoice, type Period } from '../../history/filters.ts';

/** What the log is narrowed to. The page keeps it. */
const props = defineProps<{ filter: LogFilter; lines: readonly LogLine[] }>();
const emit = defineEmits<{ change: [filter: LogFilter] }>();

const { t } = useI18n();
const { devices, capabilities, accounts, tokens, automations } = useLogChoices(
  () => props.filter,
  () => props.lines,
);

const kinds = computed(() => (['commands', 'automations'] satisfies KindChoice[]).map((value) => ({ value, title: t(`log.kinds.${value}`) })));
const outcomes = computed(() => OUTCOMES.map((value) => ({ value, title: t(`log.outcomes.${value}`) })));
const periods = computed(() => PERIODS.map((value) => ({ value, title: t(`log.periods.${value}`) })));

/** A list that is cleared gives null. */
function choose(changes: { [Name in keyof LogFilter]?: LogFilter[Name] | null }): void {
  const next = Object.fromEntries(Object.entries({ ...props.filter, ...changes }).filter(([, value]) => value !== null)) as LogFilter;
  emit('change', next);
}

const chooseDevice = (device: string | null) => choose({ device, capability: null });
/** A token belongs to someone. */
const chooseAccount = (account: string | null) => choose({ account, token: null });
const choosePeriod = (period: Period | null) => choose({ period, from: null, to: null });
const chooseTime = (name: 'from' | 'to', value: string) => choose({ [name]: value === '' ? null : new Date(value).toISOString() });
const localTime = (value: string | undefined) => (value === undefined ? '' : toLocalTime(value));
</script>

<template>
  <div class="filters" role="group" :aria-label="t('log.filters')">
    <v-select
      :model-value="filter.period ?? null"
      :items="periods"
      :placeholder="t('log.period')"
      :aria-label="t('log.period')"
      clearable
      hide-details
      @update:model-value="choosePeriod"
    />
    <template v-if="filter.period === 'custom'">
      <v-text-field
        v-for="name in ['from', 'to'] as const"
        :key="name"
        :model-value="localTime(filter[name])"
        :prefix="t(`log.${name}`)"
        :aria-label="t(`log.${name}`)"
        type="datetime-local"
        max="9999-12-31T23:59"
        class="time"
        hide-details
        @change="(event: Event) => chooseTime(name, (event.target as HTMLInputElement).value)"
      />
    </template>
    <v-select
      :model-value="filter.device ?? null"
      :items="devices"
      :placeholder="t('access.device')"
      :aria-label="t('access.device')"
      clearable
      hide-details
      @update:model-value="chooseDevice"
    />
    <v-select
      v-if="filter.device !== undefined"
      :model-value="filter.capability ?? null"
      :items="capabilities"
      :placeholder="t('access.capability')"
      :aria-label="t('access.capability')"
      clearable
      hide-details
      @update:model-value="(capability: string | null) => choose({ capability })"
    />
    <v-select
      :model-value="filter.account ?? null"
      :items="accounts"
      :placeholder="t('log.person')"
      :aria-label="t('log.person')"
      clearable
      hide-details
      @update:model-value="chooseAccount"
    />
    <v-select
      :model-value="filter.token ?? null"
      :items="tokens"
      :placeholder="t('log.token')"
      :aria-label="t('log.token')"
      clearable
      hide-details
      @update:model-value="(token: string | null) => choose({ token })"
    />
    <v-select
      :model-value="filter.automation ?? null"
      :items="automations"
      :placeholder="t('nav.automation')"
      :aria-label="t('nav.automation')"
      clearable
      hide-details
      @update:model-value="(automation: string | null) => choose({ automation })"
    />
    <v-select
      :model-value="filter.kind ?? null"
      :items="kinds"
      :placeholder="t('log.kind')"
      :aria-label="t('log.kind')"
      clearable
      hide-details
      @update:model-value="(kind: KindChoice | null) => choose({ kind })"
    />
    <v-select
      :model-value="filter.outcomes ?? []"
      :items="outcomes"
      :placeholder="t('log.outcome')"
      :aria-label="t('log.outcome')"
      multiple
      clearable
      hide-details
      @update:model-value="(chosen: OutcomeChoice[] | null) => choose({ outcomes: chosen?.length ? chosen : null })"
    />
    <v-btn v-if="countFilters(filter) > 0" height="48" @click="emit('change', {})">{{ t('log.clear') }}</v-btn>
  </div>
</template>

<style scoped>
.filters {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr));
  gap: 10px;
}

@media (width >= 600px) {
  .time {
    grid-column: span 2;
  }
}
</style>
