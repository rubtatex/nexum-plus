<script setup lang="ts">
import type { AudioClient, AudioOutput } from '@nexumplus/core/api-types';
import { computed, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import ClientNameDialog from '../../components/audio/ClientNameDialog.vue';
import DefaultOutputs from '../../components/audio/DefaultOutputs.vue';
import SoundDevice from '../../components/audio/SoundDevice.vue';
import ConfirmDialog from '../../components/ConfirmDialog.vue';
import MoreMenu from '../../components/MoreMenu.vue';
import { useAction } from '../../composables/action.ts';
import { useFormat } from '../../composables/format.ts';
import { useAudioStore } from '../../stores/audio.ts';
import { useDevicesStore } from '../../stores/devices.ts';
import { useSessionStore } from '../../stores/session.ts';

/** Where sounds are heard. By default, for whoever manages the server; for each device, for whoever configures it. */
const { t } = useI18n();
const format = useFormat();
const session = useSessionStore();
const { api } = session;
const audio = useAudioStore();
const devices = useDevicesStore();

const mayManage = computed(() => session.can('system.manage'));
const sources = computed(() => devices.list.filter((device) => device.audio !== null));

const reading = useAction();
// The server only looks at what its machine has when it is asked to; the topic then tells.
void reading.run(async () => void (await api.audio.read()));

const clients = shallowRef<ReadonlyMap<string, AudioClient>>(new Map());
const listing = useAction();
const load = () =>
  listing.run(async () => {
    clients.value = new Map((await api.audio.clients()).map((client) => [client.output, client]));
  });
/** Changes when one came, left, was renamed or forgotten. Undefined for whoever may not ask who they are. */
const signature = computed(() => {
  if (!mayManage.value) return undefined;
  const known = audio.outputs.filter(({ kind }) => kind === 'client');
  return known.map(({ id, name, available }) => `${id} ${available} ${name}`).join('\n');
});
watch(
  signature,
  (next) => {
    if (next === undefined) clients.value = new Map();
    else void load();
  },
  { immediate: true },
);

const groups = computed(() => {
  const of = (wanted: AudioOutput['kind']) => audio.outputs.filter(({ kind }) => kind === wanted);
  return [
    { kind: 'server', outputs: of('server') },
    { kind: 'client', outputs: of('client') },
    { kind: 'integration', outputs: of('integration') },
  ] as const;
});

function describe(id: string): string {
  const client = clients.value.get(id);
  if (!client) return '';
  return client.connected ? client.account.name : `${client.account.name}, ${t('audio.seen', { date: format.dateTime(client.lastSeenAt) })}`;
}

const target = ref<AudioClient>();
const renaming = ref(false);
const forgetting = ref(false);
function ask(question: 'rename' | 'forget', client: AudioClient): void {
  target.value = client;
  if (question === 'rename') renaming.value = true;
  else forgetting.value = true;
}
async function forget(): Promise<void> {
  if (target.value) await api.audio.forgetClient(target.value.id);
}
</script>

<template>
  <div class="page">
    <v-alert v-if="reading.error.value ?? listing.error.value" type="error" :text="reading.error.value ?? listing.error.value ?? ''" />
    <v-card v-if="mayManage" class="card">
      <h2 class="card-title">{{ t('audio.default') }}</h2>
      <DefaultOutputs />
    </v-card>

    <v-card v-if="sources.length > 0" class="card">
      <h2 class="card-title">{{ t('audio.devices') }}</h2>
      <SoundDevice v-for="device in sources" :key="device.id" :device="device" />
    </v-card>

    <v-card v-for="{ kind, outputs } in groups" :key="kind" class="card">
      <h2 class="card-title">{{ t(`audio.kinds.${kind}`) }}</h2>
      <p v-if="outputs.length === 0" class="muted ma-0">{{ t('audio.none') }}</p>
      <div v-for="output in outputs" :key="output.id" class="output">
        <div class="output__text">
          <div class="font-weight-bold">{{ output.name }}</div>
          <div v-if="clients.has(output.id)" class="muted">{{ describe(output.id) }}</div>
        </div>
        <span class="muted">{{ output.available ? t('audio.ready') : t('audio.offline') }}</span>
        <MoreMenu v-if="clients.has(output.id)" :label="t('users.actions', { name: output.name })">
          <v-list-item :prepend-icon="icons.edit" :title="t('device.rename')" @click="ask('rename', clients.get(output.id)!)" />
          <v-list-item :prepend-icon="icons.delete" :title="t('audio.forget')" @click="ask('forget', clients.get(output.id)!)" />
        </MoreMenu>
      </div>
    </v-card>
  </div>

  <ClientNameDialog v-if="target" :key="target.id + target.name" v-model="renaming" :client="target" @saved="load" />
  <ConfirmDialog
    v-model="forgetting"
    :title="t('audio.forgetTitle', { name: target?.name ?? '' })"
    :confirm-label="t('audio.forget')"
    :action="forget"
  />
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px;
}

.output {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 64px;
  padding: 10px 14px;
  border-radius: 10px;
  background: rgb(var(--v-theme-raised));
}

.output__text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
