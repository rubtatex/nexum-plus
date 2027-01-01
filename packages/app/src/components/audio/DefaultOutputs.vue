<script setup lang="ts">
import type { AudioTest } from '@nexumplus/core/api-types';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAction } from '../../composables/action.ts';
import { useAudioStore } from '../../stores/audio.ts';
import { useSessionStore } from '../../stores/session.ts';
import TargetChoice from './TargetChoice.vue';

/** Where the server is heard by default, and a sound to try it. */
defineProps<{ withBrowser?: boolean }>();

const { t } = useI18n();
const { api } = useSessionStore();
const audio = useAudioStore();

const choosing = useAction();
const testing = useAction();
const failures = ref<AudioTest['failures']>([]);

function choose(targets: string[] | null) {
  failures.value = [];
  return choosing.run(async () => void (await api.audio.setDefault({ targets })));
}

function test() {
  failures.value = [];
  // Null: those in force, as the server knows them.
  return testing.run(async () => {
    failures.value = (await api.audio.test({ targets: null })).failures;
  });
}
const silent = computed(() => failures.value.map(({ output, reason }) => t(`audio.failures.${reason}`, { name: audio.nameOf(output) })).join(' '));

/** What it comes to is only known while it is in force. */
const automatic = computed(() =>
  audio.isDefaultChosen || audio.defaultTargets.length === 0
    ? t('audio.automatic')
    : t('audio.automaticOn', { names: audio.defaultTargets.map(audio.nameOf).join(', ') }),
);
</script>

<template>
  <div class="outputs">
    <TargetChoice
      :label="t('audio.outputs')"
      :chosen="audio.isDefaultChosen ? audio.defaultTargets : null"
      :fallback="audio.defaultTargets"
      :fallback-label="automatic"
      :disabled="choosing.busy.value"
      :with-browser="withBrowser"
      @choose="choose"
    />
    <v-btn class="align-self-start" :disabled="choosing.busy.value" :loading="testing.busy.value" @click="test">{{ t('audio.test') }}</v-btn>
    <v-alert v-if="choosing.error.value" type="error" :text="choosing.error.value" />
    <v-alert v-if="testing.error.value" type="error" :text="testing.error.value" />
    <v-alert v-if="silent" type="warning" :text="silent" />
  </div>
</template>

<style scoped>
.outputs {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
</style>
