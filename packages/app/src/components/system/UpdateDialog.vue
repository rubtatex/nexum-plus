<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useFormat } from '../../composables/format.ts';
import { useLiveBlockers } from '../../composables/live-blockers.ts';
import { useNow } from '../../composables/now.ts';
import { usePageVisible } from '../../composables/on-screen.ts';
import { useUpdateErrorText } from '../../composables/update-text.ts';
import { useRestartStore } from '../../stores/restart.ts';
import { useSessionStore } from '../../stores/session.ts';
import { useUpdateStore } from '../../stores/update.ts';
import { useUpdateFlow } from '../../update/preview-flow.ts';
import AppDialog from '../AppDialog.vue';
import DownloadBar from '../DownloadBar.vue';
import FactList from '../FactList.vue';
import ReleaseNotes from '../ReleaseNotes.vue';
import BlockerList from './BlockerList.vue';

/** Downloads a version of the server, shows what it is, and installs it once confirmed. */
const props = defineProps<{ version: string; nodeVersion: string | undefined }>();
const open = defineModel<boolean>({ required: true });

const { t } = useI18n();
const format = useFormat();
const update = useUpdateStore();
const restart = useRestartStore();
const errorText = useUpdateErrorText();
const { preview, error, isDownloading, isInstalling, start, confirm, expire, leave, reset } = useUpdateFlow(useSessionStore().api);

/** Another one when the server says that it has to come first. */
const wanted = ref('');
function begin(version: string): void {
  wanted.value = version;
  void start({ version });
}

watch(open, (isOpen) => {
  if (!isOpen) leave();
  else {
    reset();
    begin(props.version);
  }
});
onScopeDispose(leave);

const isVisible = usePageVisible();
const now = useNow(() => open.value && isVisible.value && preview.value !== undefined);
watch(now, (moment) => {
  if (preview.value && moment >= Date.parse(preview.value.expiresAt)) expire();
});

/** As last told: by a refusal, or by the preview. */
const told = computed(() => (error.value?.code === 'device_in_use' ? error.value.blockers : (preview.value?.blockers ?? [])));
const listed = ref(told.value);
watch(told, (blockers) => {
  // Another refusal says nothing of them.
  if (!error.value || error.value.code === 'device_in_use') listed.value = blockers;
});
const blockers = useLiveBlockers(() => listed.value);

async function install(): Promise<void> {
  const shown = preview.value;
  if (!shown) return;
  const isAccepted = (await confirm()) !== undefined;
  // The answer may be lost with the server that gave it.
  if (isAccepted || (error.value?.code === 'unreachable' && update.status?.step === 'restarting')) {
    restart.begin({ from: shown.installedVersion, to: shown.version });
  }
}

const title = computed(() => t(preview.value ? 'update.installTitle' : 'update.release', { version: wanted.value }));
const stepLabel = computed(() => t(`update.steps.${update.status?.step ?? 'checking'}`));
const isOtherNode = (version: string) => props.nodeVersion !== undefined && props.nodeVersion.replace(/^v/, '') !== version;
const facts = computed(() => {
  if (!preview.value) return [];
  const { version, installedVersion, publishedAt, size, nodeVersion, convertsData } = preview.value;
  return [
    { label: t('system.version'), value: version },
    { label: t('store.installedVersion'), value: installedVersion },
    ...(publishedAt ? [{ label: t('store.published'), value: format.date(publishedAt) }] : []),
    { label: t('store.size'), value: format.bytes(size) },
    ...(isOtherNode(nodeVersion) ? [{ label: t('system.node'), value: nodeVersion }] : []),
    ...(convertsData ? [{ label: t('update.data'), value: t('update.converted') }] : []),
  ];
});
const message = computed(() => {
  // Its list says it.
  if (!error.value || error.value.code === 'device_in_use') return undefined;
  return errorText(error.value, update.status);
});
const first = computed(() => (error.value?.code === 'too_old' ? error.value.version : undefined));
</script>

<template>
  <AppDialog v-model="open" :title="title" persistent>
    <DownloadBar v-if="isDownloading" :label="stepLabel" :download="update.status?.download" />
    <template v-if="preview">
      <FactList :facts="facts" />
      <ReleaseNotes :notes="preview.notes" />
      <BlockerList :blockers="blockers" />
      <v-alert type="warning" :text="t('update.restarts')" />
    </template>
    <v-alert v-if="message" type="error" :text="message" />
    <template #actions>
      <v-btn :disabled="isInstalling" @click="open = false">{{ t('common.cancel') }}</v-btn>
      <!-- While something is in use, it only asks the server again: nothing forces it. -->
      <v-btn v-if="preview" :color="blockers.length > 0 ? undefined : 'primary'" :loading="isInstalling" @click="install">
        {{ t(blockers.length > 0 ? 'common.retry' : 'store.install') }}
      </v-btn>
      <v-btn v-else-if="first" color="primary" @click="begin(first)">{{ t('update.install', { version: first }) }}</v-btn>
      <v-btn v-else-if="error" color="primary" @click="begin(wanted)">{{ t('common.retry') }}</v-btn>
    </template>
  </AppDialog>
</template>
