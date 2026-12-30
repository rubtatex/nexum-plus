<script setup lang="ts">
import type { EraseHistoryRequest } from '@nexumplus/core/api-types';
import { computed, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { ApiError } from '../../api/client.ts';
import { useFormat } from '../../composables/format.ts';
import type { Erasing } from '../../history/settings.ts';
import { useDevicesStore } from '../../stores/devices.ts';
import { useSessionStore } from '../../stores/session.ts';
import ConfirmDialog from '../ConfirmDialog.vue';
import LabeledField from '../LabeledField.vue';

/** Asks before erasing, naming what goes. */
const props = defineProps<{ what: Erasing; erase: (body: EraseHistoryRequest) => Promise<void> }>();
const open = defineModel<boolean>({ required: true });

/** Where devices that were removed are still named. */
const LINES = 200;

const { t } = useI18n();
const format = useFormat();
const session = useSessionStore();
const devices = useDevicesStore();

const before = ref('');
const device = ref<string | null>(null);
const removed = shallowRef<ReadonlyMap<string, string>>(new Map());

async function readRemoved(): Promise<void> {
  try {
    const { lines } = await session.api.log.read({ limit: LINES });
    removed.value = new Map(lines.flatMap(({ deviceId, deviceName }) => (deviceId !== null && deviceName !== null ? [[deviceId, deviceName]] : [])));
  } catch (error) {
    // Those that are there are enough.
    if (!(error instanceof ApiError)) throw error;
  }
}
watch(
  open,
  (isOpen) => {
    if (!isOpen) return;
    before.value = '';
    device.value = null;
    if (props.what === 'device') void readRemoved();
  },
  { immediate: true },
);

const choices = computed(() => {
  const present = [...(devices.summaries?.values() ?? [])].map(({ id, name }) => ({ value: id, title: name }));
  const gone = [...removed.value].filter(([id]) => !devices.summaries?.has(id)).map(([id, name]) => ({ value: id, title: t('history.removed', { name }) }));
  return [...present, ...gone];
});

const time = computed(() => {
  const ms = Date.parse(before.value);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
});
const body = computed<EraseHistoryRequest | undefined>(() => {
  if (props.what === 'everything') return { everything: true };
  if (props.what === 'before') return time.value === undefined ? undefined : { before: time.value };
  return device.value === null ? undefined : { device: device.value };
});
const title = computed(() => {
  if (props.what === 'everything') return t('history.allTitle');
  if (props.what === 'before') return time.value === undefined ? t('history.eraseBefore') : t('history.beforeTitle', { date: format.dateTime(time.value) });
  const name = choices.value.find(({ value }) => value === device.value)?.title;
  return name === undefined ? t('history.eraseDevice') : t('history.deviceTitle', { name });
});
</script>

<template>
  <ConfirmDialog v-model="open" :title="title" :confirm-label="t('history.erase')" :action="() => erase(body!)" :disabled="body === undefined">
    <LabeledField v-if="what === 'before'" v-slot="{ id }" :label="t('history.before')">
      <v-text-field :id="id" v-model="before" type="datetime-local" max="9999-12-31T23:59" hide-details />
    </LabeledField>
    <LabeledField v-if="what === 'device'" v-slot="{ id }" :label="t('access.device')">
      <v-select :id="id" v-model="device" :items="choices" hide-details />
    </LabeledField>
  </ConfirmDialog>
</template>
