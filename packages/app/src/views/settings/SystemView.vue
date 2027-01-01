<script setup lang="ts">
import type { SystemInfo } from '@nexumplus/core/api-types';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import HistorySettings from '../../components/history/HistorySettings.vue';
import LabeledField from '../../components/LabeledField.vue';
import McpCard from '../../components/system/McpCard.vue';
import NetworkNameCard from '../../components/system/NetworkNameCard.vue';
import UpdateCard from '../../components/system/UpdateCard.vue';
import { useAction } from '../../composables/action.ts';
import { useFormat } from '../../composables/format.ts';
import { useRules } from '../../composables/rules.ts';
import { useTopic } from '../../stores/live.ts';
import { useSessionStore } from '../../stores/session.ts';
import { useUpdateStore } from '../../stores/update.ts';

const { t } = useI18n();
const format = useFormat();
const session = useSessionStore();
const { api } = session;
const update = useUpdateStore();
const rules = useRules();
const { error, run } = useAction();

const info = ref<SystemInfo>();
const installation = ref('');
const name = ref('');
const nameValid = ref(false);
const naming = useAction();
void run(async () => {
  const [system, settings] = await Promise.all([api.system.info(), api.settings.read()]);
  info.value = system;
  name.value = installation.value = settings.name;
});

async function rename(): Promise<void> {
  if (!nameValid.value) return;
  await naming.run(async () => {
    name.value = installation.value = (await api.settings.update({ name: name.value.trim() })).name;
  });
}

const health = useTopic('system/health');
const numberOf = (key: string): number | undefined => {
  const value = health.value?.[key];
  return typeof value === 'number' ? value : undefined;
};
const show = (key: string, formatter: (value: number) => string): string => {
  const value = numberOf(key);
  return value === undefined ? '–' : formatter(value);
};

const memoryPercent = computed(() => {
  const total = numberOf('memoryTotal');
  return total ? ((numberOf('memoryUsed') ?? 0) / total) * 100 : 0;
});

const bar = { color: 'primary', bgColor: 'surface-variant', bgOpacity: 1, height: 10, rounded: true };
</script>

<template>
  <UpdateCard class="mb-4" :node-version="info?.nodeVersion" />

  <v-card class="card mb-4">
    <h2 class="card-title">{{ t('system.live') }}</h2>
    <p v-if="!health" class="muted ma-0">{{ t('system.waiting') }}</p>
    <template v-else>
      <div>
        <div class="row mb-2">
          <span>{{ t('system.cpu') }}</span>
          <span class="number">{{ show('cpuPercent', format.percent) }}</span>
        </div>
        <v-progress-linear :model-value="numberOf('cpuPercent') ?? 0" :aria-label="t('system.cpu')" v-bind="bar" />
      </div>
      <div>
        <div class="row mb-2">
          <span>{{ t('system.memory') }}</span>
          <span class="number">
            {{
              t('system.memoryDetail', {
                used: show('memoryUsed', format.bytes),
                total: show('memoryTotal', format.bytes),
              })
            }}
          </span>
        </div>
        <v-progress-linear :model-value="memoryPercent" :aria-label="t('system.memory')" v-bind="bar" />
      </div>
      <div class="row">
        <span>{{ t('system.process') }}</span>
        <span class="number">{{ show('processRss', format.bytes) }}</span>
      </div>
      <div class="row">
        <span>{{ t('system.uptime') }}</span>
        <span class="number">{{ show('uptime', format.duration) }}</span>
      </div>
    </template>
  </v-card>

  <!-- A version just started does not open the file before it is sure to stay. -->
  <HistorySettings v-if="session.can('history.view')" :key="String(update.status?.settling === true)" class="mb-4" />

  <NetworkNameCard v-if="session.can('system.manage')" class="mb-4" />

  <McpCard v-if="session.can('system.manage')" class="mb-4" />

  <v-alert v-if="error" type="error" :text="error" />
  <v-card v-if="info" class="card">
    <h2 class="card-title">{{ t('system.about') }}</h2>
    <v-form v-if="session.can('system.manage')" v-model="nameValid" @submit.prevent="rename">
      <LabeledField v-slot="{ id }" :label="t('fields.installation')">
        <div class="rename">
          <v-text-field :id="id" v-model="name" :rules="[rules.required]" maxlength="64" autocomplete="off" />
          <v-btn type="submit" :disabled="name.trim() === installation" :loading="naming.busy.value" height="48">
            {{ t('common.save') }}
          </v-btn>
        </div>
      </LabeledField>
      <v-alert v-if="naming.error.value" type="error" :text="naming.error.value" />
    </v-form>
    <div v-else class="row">
      <span>{{ t('fields.installation') }}</span><span class="number">{{ installation }}</span>
    </div>
    <div class="row">
      <span>{{ t('system.node') }}</span><span class="number">{{ info.nodeVersion }}</span>
    </div>
    <div class="row">
      <span>{{ t('system.platform') }}</span><span class="number">{{ info.platform }} {{ info.arch }}</span>
    </div>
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

.rename {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  max-width: 440px;
}

.number {
  color: rgb(var(--v-theme-on-surface));
  font-size: 17px;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  text-align: end;
}
</style>
