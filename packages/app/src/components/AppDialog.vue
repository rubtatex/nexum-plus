<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { useDevicesStore } from '../stores/devices.ts';
import { useSafetyStore } from '../stores/safety.ts';
import GeneralStopButton from './GeneralStopButton.vue';

/**
 * A titled dialog. The `actions` slot holds its buttons, the main one last. The general stop of the
 * page is out of reach behind it, so the dialog brings its own.
 */
defineProps<{ title: string; persistent?: boolean }>();
const open = defineModel<boolean>({ required: true });

const { t } = useI18n();
const devices = useDevicesStore();
const safety = useSafetyStore();
</script>

<template>
  <v-dialog v-model="open" max-width="460" :persistent="persistent" :aria-label="title">
    <div v-if="devices.summaries?.size" class="above">
      <strong v-if="safety.active" role="status" class="above__state">{{ t('stop.active') }}</strong>
      <GeneralStopButton />
    </div>
    <v-card role="document" class="dialog">
      <h2 class="card-title">{{ title }}</h2>
      <slot />
      <div class="actions"><slot name="actions" /></div>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.above {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
  margin-bottom: 12px;
}

.above__state {
  padding: 8px 12px;
  border-radius: 10px;
  background: rgb(var(--v-theme-stopped));
  color: rgb(var(--v-theme-on-stopped));
}

.dialog {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 24px;
  overflow-wrap: anywhere;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
</style>
