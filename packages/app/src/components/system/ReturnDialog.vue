<script setup lang="ts">
import type { ReturnPreview } from '@nexumplus/core/api-types';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { ApiError } from '../../api/client.ts';
import { useFormat } from '../../composables/format.ts';
import { useLiveBlockers } from '../../composables/live-blockers.ts';
import { useLostText } from '../../composables/lost-text.ts';
import { usePageVisible } from '../../composables/on-screen.ts';
import { useUpdateErrorText } from '../../composables/update-text.ts';
import { useRestartStore } from '../../stores/restart.ts';
import { useSessionStore } from '../../stores/session.ts';
import { useUpdateStore } from '../../stores/update.ts';
import AppDialog from '../AppDialog.vue';
import FactList from '../FactList.vue';
import BlockerList from './BlockerList.vue';

/** Says what the return to the previous version loses, then returns to it. */
const props = defineProps<{ version: string }>();
const open = defineModel<boolean>({ required: true });

/** How often the server is asked what still stands in the way. */
const LOOK_MS = 3_000;

const { t } = useI18n();
const format = useFormat();
const { update: api } = useSessionStore().api;
const update = useUpdateStore();
const restart = useRestartStore();
const errorText = useUpdateErrorText();
const lostText = useLostText();

const preview = shallowRef<ReturnPreview>();
const error = shallowRef<ApiError>();
const isReading = shallowRef(false);
const isReturning = shallowRef(false);

async function read(): Promise<void> {
  if (isReading.value) return;
  isReading.value = true;
  try {
    preview.value = await api.describeReturn();
    error.value = undefined;
  } catch (caught) {
    if (!(caught instanceof ApiError)) throw caught;
    error.value = caught;
  } finally {
    isReading.value = false;
  }
}
watch(open, (isOpen) => {
  if (!isOpen) return;
  preview.value = undefined;
  error.value = undefined;
  void read();
});

const listed = computed(() => preview.value?.blockers ?? []);
const blockers = useLiveBlockers(() => listed.value);
const isVisible = usePageVisible();
watch(
  () => open.value && isVisible.value && listed.value.length > 0,
  (isWaiting, _before, onCleanup) => {
    if (!isWaiting) return;
    const timer = setInterval(() => !isReturning.value && void read(), LOOK_MS);
    onCleanup(() => clearInterval(timer));
  },
);

async function goBack(): Promise<void> {
  const shown = preview.value;
  if (!shown || isReturning.value) return;
  const from = update.status?.version ?? '';
  isReturning.value = true;
  error.value = undefined;
  try {
    await api.goBack({ version: shown.version });
    restart.begin({ from, to: shown.version });
  } catch (caught) {
    if (!(caught instanceof ApiError)) throw caught;
    // The answer may be lost with the server that gave it.
    if (caught.code === 'unreachable' && update.status?.step === 'restarting') restart.begin({ from, to: shown.version });
    else if (caught.code === 'device_in_use') preview.value = { ...shown, blockers: [...caught.blockers] };
    else error.value = caught;
  } finally {
    isReturning.value = false;
  }
}
</script>

<template>
  <AppDialog v-model="open" :title="t('update.returnTitle', { version: props.version })" :persistent="isReturning">
    <v-progress-linear v-if="!preview && !error" indeterminate :aria-label="t('update.steps.checking')" color="primary" height="4" rounded />
    <template v-if="preview">
      <v-alert type="warning" :text="t('update.lostSince', { date: format.dateTime(preview.savedAt) })" />
      <FactList :facts="lostText(preview)" />
      <BlockerList :blockers="blockers" />
      <p class="ma-0 text-secondary">{{ t('update.signInAgain') }} {{ t('update.restarts') }}</p>
    </template>
    <v-alert v-if="error" type="error" :text="errorText(error, update.status)" />
    <template #actions>
      <v-btn :disabled="isReturning" @click="open = false">{{ t('common.cancel') }}</v-btn>
      <v-btn v-if="preview" color="danger" :loading="isReturning" :disabled="blockers.length > 0" @click="goBack">
        {{ t('update.returnConfirm') }}
      </v-btn>
      <v-btn v-else-if="error" color="primary" :loading="isReading" @click="read">{{ t('common.retry') }}</v-btn>
    </template>
  </AppDialog>
</template>
