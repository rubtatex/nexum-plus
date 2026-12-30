<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue';
import { useI18n } from 'vue-i18n';
import DeviceCard from '../components/device/DeviceCard.vue';
import DeviceSettings from '../components/device/DeviceSettings.vue';
import { useDevicesStore } from '../stores/devices.ts';
import { useLiveStore } from '../stores/live.ts';
import { useSessionStore } from '../stores/session.ts';

const props = defineProps<{ id: string }>();

// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- ESLint cannot see the type of .vue files
const DeviceHistory = defineAsyncComponent(() => import('../components/history/DeviceHistory.vue'));

const { t } = useI18n();
const session = useSessionStore();
const live = useLiveStore();
const devices = useDevicesStore();

const device = computed(() => devices.list.find(({ id }) => id === props.id));
const isGone = computed(() => devices.summaries !== undefined && !devices.summaries.has(props.id));
/** The card follows the topic. */
const state = computed(() => live.topics.get(`device/${props.id}`));
</script>

<template>
  <div v-if="device" :key="id" class="page">
    <DeviceCard :id="id" />
    <DeviceSettings v-if="devices.isConfigurable(id)" :device="device" :state="state" />
    <DeviceHistory v-if="session.can('history.view')" :device="device" class="history" />
  </div>
  <p v-else-if="isGone" class="ma-0 text-secondary">{{ t('errors.unknown_device') }}</p>
</template>

<style scoped>
.page {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
  align-items: start;
  gap: 16px;
}

.history {
  grid-column: 1 / -1;
}
</style>
