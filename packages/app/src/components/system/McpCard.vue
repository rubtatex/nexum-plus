<script setup lang="ts">
import type { McpSettings } from '@nexumplus/core/api-types';
import { ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useAction } from '../../composables/action.ts';
import { useSessionStore } from '../../stores/session.ts';
import LabeledField from '../LabeledField.vue';

/** Whether assistants can connect, and where. What each may do is that of its access token. */
const { t } = useI18n();
const { mcp } = useSessionStore().api;

const settings = shallowRef<McpSettings>();
const reading = useAction();
const changing = useAction();
void reading.run(async () => void (settings.value = await mcp.settings()));
const change = (enabled: boolean) => changing.run(async () => void (settings.value = await mcp.updateSettings({ enabled })));

/** As this browser reaches the server: another machine of the network does the same. */
const address = `${window.location.origin}/api/v1/mcp`;
const copied = ref(false);
/** Browsers only offer it over HTTPS or on localhost; elsewhere the field is selected by a click. */
const canCopy = window.isSecureContext;
async function copy(): Promise<void> {
  await navigator.clipboard.writeText(address);
  copied.value = true;
}
</script>

<template>
  <v-card class="card">
    <h2 class="card-title">{{ t('mcp.title') }}</h2>
    <v-alert v-if="reading.error.value ?? changing.error.value" type="error" :text="reading.error.value ?? changing.error.value ?? ''" />
    <template v-if="settings">
      <div class="row">
        <span>{{ t('mcp.enabled') }}</span>
        <v-switch
          :model-value="settings.enabled"
          :aria-label="t('mcp.enabled')"
          :loading="changing.busy.value"
          color="primary"
          class="flex-grow-0"
          hide-details
          @update:model-value="change(!settings!.enabled)"
        />
      </div>
      <LabeledField v-slot="{ id }" :label="t('mcp.address')">
        <div class="address">
          <v-text-field :id="id" :model-value="address" readonly hide-details @focus="($event.target as HTMLInputElement).select()" />
          <v-btn v-if="canCopy" :prepend-icon="icons.copy" height="48" @click="copy">{{ copied ? t('common.copied') : t('common.copy') }}</v-btn>
        </div>
      </LabeledField>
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

.address {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  max-width: 560px;
}
</style>
