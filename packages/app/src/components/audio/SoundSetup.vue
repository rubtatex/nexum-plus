<script setup lang="ts">
import { useAction } from '../../composables/action.ts';
import { useSessionStore } from '../../stores/session.ts';
import DefaultOutputs from './DefaultOutputs.vue';
import SoundNotice from './SoundNotice.vue';

/** The step of the guided setup about sound. */
const { api } = useSessionStore();
const { error, run } = useAction();
// The server only looks at what its machine has when it is asked to; the topic then tells.
void run(async () => void (await api.audio.read()));
</script>

<template>
  <v-alert v-if="error" type="error" class="mb-4" :text="error" />
  <DefaultOutputs with-browser />
  <SoundNotice />
</template>
