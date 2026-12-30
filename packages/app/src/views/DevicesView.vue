<script setup lang="ts">
import { watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../brand/icons.ts';
import AvailabilityMark from '../components/device/AvailabilityMark.vue';
import NoDevice from '../components/device/NoDevice.vue';
import { useAction } from '../composables/action.ts';
import { shapeOf } from '../devices/capabilities.ts';
import { useDevicesStore } from '../stores/devices.ts';
import { useIntegrationsStore } from '../stores/integrations.ts';
import { useSessionStore } from '../stores/session.ts';

const { t } = useI18n();
const session = useSessionStore();
const devices = useDevicesStore();
const integrations = useIntegrationsStore();
const { error, run } = useAction();

// Only for the names of the integrations.
watch(
  () => session.can('integrations.manage'),
  (allowed) => {
    if (allowed) void run(integrations.load);
  },
  { immediate: true },
);
</script>

<template>
  <v-alert v-if="error" type="error" class="mb-4" :text="error" />
  <NoDevice v-if="devices.summaries?.size === 0" />
  <template v-else>
    <v-btn
      v-if="session.can('integrations.manage')"
      color="primary"
      :prepend-icon="icons.add"
      :to="{ name: 'integrations' }"
      class="mb-4"
    >
      {{ t('home.add') }}
    </v-btn>
    <ul class="devices">
      <li v-for="device in devices.list" :key="device.id">
        <router-link :to="{ name: 'device', params: { id: device.id } }" class="row-card device">
          <span class="tile"><v-icon :icon="icons[shapeOf(device)]" /></span>
          <span class="device__text">
            <strong>{{ devices.summaries?.get(device.id)?.name }}</strong>
            <span class="muted metas">
              <span>{{ integrations.nameOf(device.integration) }}</span>
              <span v-if="devices.summaries?.get(device.id)?.active" class="text-accent font-weight-bold">
                {{ t('device.active') }}
              </span>
              <span v-else-if="devices.summaries?.get(device.id)?.available">{{ t('device.idle') }}</span>
            </span>
          </span>
          <AvailabilityMark :available="devices.summaries?.get(device.id)?.available ?? false" />
        </router-link>
      </li>
    </ul>
  </template>
  <v-btn v-if="devices.error" :prepend-icon="icons.reload" @click="devices.load">{{ t('common.retry') }}</v-btn>
</template>

<style scoped>
.devices {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.device {
  flex-wrap: nowrap;
  color: inherit;
  text-decoration: none;
}

.device:hover {
  background: rgb(var(--v-theme-raised));
}

.device__text {
  display: grid;
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.metas {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
}
</style>
