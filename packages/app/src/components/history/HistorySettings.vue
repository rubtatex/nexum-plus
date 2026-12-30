<script setup lang="ts">
import type { EraseHistoryRequest, HistorySettings, UpdateHistorySettingsRequest } from '@nexumplus/core/api-types';
import { computed, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useAction } from '../../composables/action.ts';
import { useFormat } from '../../composables/format.ts';
import { LOG_TOPIC, useRecording } from '../../composables/log-feed.ts';
import { KEPT_DAYS, type Erasing } from '../../history/settings.ts';
import { useTopic } from '../../stores/live.ts';
import { useSessionStore } from '../../stores/session.ts';
import LabeledField from '../LabeledField.vue';
import MoreMenu from '../MoreMenu.vue';
import EraseDialog from './EraseDialog.vue';
import RecordingState from './RecordingState.vue';

/** What is recorded, for how long, and what it weighs. */
const { t } = useI18n();
const format = useFormat();
const session = useSessionStore();
const { history } = session.api;

const settings = shallowRef<HistorySettings>();
const reading = useAction();
const changing = useAction();
const load = () => reading.run(async () => void (settings.value = await history.settings()));
void load();

// Someone else may change it, and what is wrong comes and goes.
useTopic(LOG_TOPIC);
const { isOff, problem, revision } = useRecording();
watch([isOff, problem, revision], (_now, [, , before]) => {
  if (before !== undefined && !changing.busy.value) void load();
});

const mayManage = computed(() => session.can('history.manage'));
const days = computed(() => KEPT_DAYS.map((value) => ({ value, title: t('history.days', value) })));
const change = (body: UpdateHistorySettingsRequest) => changing.run(async () => void (settings.value = await history.updateSettings(body)));

const share = computed(() => (settings.value?.bytes ? Math.min(100, (settings.value.bytes / settings.value.maxBytes) * 100) : 0));
const since = (time: string | null) => (time === null ? '–' : format.dateTime(time));

const what = ref<Erasing>('everything');
const isErasing = ref(false);
function askToErase(erasing: Erasing): void {
  what.value = erasing;
  isErasing.value = true;
}
const erased = ref<string>();
async function erase(body: EraseHistoryRequest): Promise<void> {
  erased.value = undefined;
  const { lines, points } = await history.erase(body);
  erased.value = t('history.erased', {
    lines: t('history.lines', { n: format.quantity(lines) }, lines),
    points: t('history.points', { n: format.quantity(points) }, points),
  });
  await load();
}
</script>

<template>
  <v-card class="card">
    <div class="row head">
      <h2 class="card-title">{{ t('history.settings') }}</h2>
      <MoreMenu v-if="mayManage" :label="t('history.actions')">
        <v-list-item :prepend-icon="icons.log" :title="t('history.eraseBefore')" @click="askToErase('before')" />
        <v-list-item :prepend-icon="icons.devices" :title="t('history.eraseDevice')" @click="askToErase('device')" />
        <v-list-item :prepend-icon="icons.delete" :title="t('history.eraseAll')" @click="askToErase('everything')" />
      </MoreMenu>
    </div>
    <RecordingState />
    <v-alert v-if="reading.error.value ?? changing.error.value" type="error" :text="reading.error.value ?? changing.error.value ?? ''" />
    <template v-if="settings">
      <template v-if="mayManage">
        <div class="row switch">
          <span>{{ t('history.recording') }}</span>
          <v-switch
            :model-value="settings.recording"
            :aria-label="t('history.recording')"
            :loading="changing.busy.value"
            color="primary"
            class="flex-grow-0"
            hide-details
            @update:model-value="change({ recording: !settings!.recording })"
          />
        </div>
        <LabeledField v-slot="{ id }" :label="t('history.kept')">
          <v-select
            :id="id"
            :model-value="settings.days"
            :items="days"
            :disabled="changing.busy.value"
            class="days"
            hide-details
            @update:model-value="(kept: HistorySettings['days']) => change({ days: kept })"
          />
        </LabeledField>
      </template>
      <template v-else>
        <div class="row">
          <span>{{ t('history.recording') }}</span><span class="number">{{ t(settings.recording ? 'device.on' : 'device.off') }}</span>
        </div>
        <div class="row">
          <span>{{ t('history.kept') }}</span><span class="number">{{ t('history.days', settings.days) }}</span>
        </div>
      </template>
      <div>
        <div class="row mb-2">
          <span>{{ t('history.size') }}</span>
          <span class="number">
            {{ t('system.memoryDetail', { used: settings.bytes === null ? '–' : format.bytes(settings.bytes), total: format.bytes(settings.maxBytes) }) }}
          </span>
        </div>
        <v-progress-linear :model-value="share" :aria-label="t('history.size')" color="primary" bg-color="surface-variant" :bg-opacity="1" height="10" rounded />
      </div>
      <div class="row">
        <span>{{ t('history.logSince') }}</span><span class="number">{{ since(settings.oldestLineAt) }}</span>
      </div>
      <div class="row">
        <span>{{ t('history.curvesSince') }}</span><span class="number">{{ since(settings.oldestPointAt) }}</span>
      </div>
    </template>
    <p v-if="erased" role="status" class="ma-0 with-icon text-secondary"><v-icon :icon="icons.confirmed" color="accent" size="16" />{{ erased }}</p>
    <EraseDialog v-if="mayManage" :key="what" v-model="isErasing" :what="what" :erase="erase" />
  </v-card>
</template>

<style scoped>
.card {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 18px;
}

.row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  color: rgb(var(--v-theme-secondary));
}

.head,
.switch {
  align-items: center;
}

.head {
  color: inherit;
}

.days {
  max-width: 240px;
}

.number {
  color: rgb(var(--v-theme-on-surface));
  font-size: 17px;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  text-align: end;
}
</style>
