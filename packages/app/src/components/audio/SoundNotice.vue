<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useErrorText } from '../../composables/action.ts';
import { useLiveStore } from '../../stores/live.ts';
import { useSoundStore } from '../../stores/sound.ts';

/** Sound is on and the browser keeps it silent, or it could not be turned on. */
const { t } = useI18n();
const errorText = useErrorText();
const live = useLiveStore();
const sound = useSoundStore();

const text = computed(() => {
  if (live.isOffline) return undefined;
  if (sound.error) return errorText(sound.error);
  return sound.isBlocked ? t('audio.blocked') : undefined;
});
</script>

<template>
  <v-snackbar :model-value="text !== undefined" :timeout="-1" location="bottom">
    {{ text }}
    <template #actions>
      <v-btn v-if="sound.error" @click="sound.error = undefined">{{ t('common.close') }}</v-btn>
      <v-btn v-else color="primary" variant="flat" @click="sound.unlock">{{ t('audio.unblock') }}</v-btn>
    </template>
  </v-snackbar>
</template>
