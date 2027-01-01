<script setup lang="ts">
import type { NetworkName, UpdateNetworkNameRequest } from '@nexumplus/core/api-types';
import { NETWORK_NAME_MAX_LENGTH } from '@nexumplus/core/api-limits';
import { onUnmounted, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAction } from '../../composables/action.ts';
import { useRules } from '../../composables/rules.ts';
import { useSessionStore } from '../../stores/session.ts';
import LabeledField from '../LabeledField.vue';

/** The name that leads to the server on the local network: the one wanted, and the one it has. */
const { t } = useI18n();
const { settings } = useSessionStore().api;
const rules = useRules();

const READ_AGAIN_MS = 1_000;

const current = shallowRef<NetworkName>();
const name = ref('');
const isValid = ref(false);
const reading = useAction();
const changing = useAction();
let timer: number | undefined;

function show(read: NetworkName): void {
  current.value = read;
  // Only just after the server started: a change is answered once it is known.
  if (read.state === 'probing') timer = window.setTimeout(() => void load(), READ_AGAIN_MS);
}
const load = () => reading.run(async () => show(await settings.networkName()));
void load().then(() => (name.value = current.value?.name ?? ''));
onUnmounted(() => window.clearTimeout(timer));

const change = (body: UpdateNetworkNameRequest) =>
  changing.run(async () => {
    window.clearTimeout(timer);
    show(await settings.updateNetworkName(body));
  });

async function rename(): Promise<void> {
  if (isValid.value) await change({ name: name.value });
}
</script>

<template>
  <v-card class="card">
    <h2 class="card-title">{{ t('networkName.title') }}</h2>
    <v-alert v-if="reading.error.value ?? changing.error.value" type="error" :text="reading.error.value ?? changing.error.value ?? ''" />
    <template v-if="current">
      <div class="row">
        <span>{{ t('networkName.enabled') }}</span>
        <v-switch
          :model-value="current.enabled"
          :aria-label="t('networkName.enabled')"
          :loading="changing.busy.value"
          color="primary"
          class="flex-grow-0"
          hide-details
          @update:model-value="change({ enabled: !current!.enabled })"
        />
      </div>
      <v-form v-model="isValid" @submit.prevent="rename">
        <LabeledField v-slot="{ id }" :label="t('networkName.name')">
          <div class="rename">
            <v-text-field
              :id="id"
              v-model="name"
              :rules="[rules.required, rules.networkName]"
              :maxlength="NETWORK_NAME_MAX_LENGTH"
              suffix=".local"
              autocomplete="off"
              autocapitalize="none"
              spellcheck="false"
            />
            <v-btn type="submit" :disabled="name === current.name" :loading="changing.busy.value" height="48">{{ t('common.save') }}</v-btn>
          </div>
        </LabeledField>
      </v-form>
      <div class="row">
        <template v-if="current.url">
          <span>{{ t('networkName.address') }}</span>
          <a :href="current.url" class="value">{{ current.url }}</a>
        </template>
        <template v-else>
          <span>{{ t('networkName.state') }}</span>
          <span class="value">{{ t(`networkName.states.${current.state}`) }}</span>
        </template>
      </div>
    </template>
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
  align-items: center;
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

.value {
  color: rgb(var(--v-theme-on-surface));
  font-weight: 700;
  overflow-wrap: anywhere;
  text-align: end;
}
</style>
