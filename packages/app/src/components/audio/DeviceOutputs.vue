<script setup lang="ts">
import type { Device } from '@nexumplus/core/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAction } from '../../composables/action.ts';
import { useAudioStore } from '../../stores/audio.ts';
import { useDevicesStore } from '../../stores/devices.ts';
import { useSessionStore } from '../../stores/session.ts';
import TargetChoice from './TargetChoice.vue';

/** Where one device is heard. */
defineProps<{ device: Device; label: string; disabled?: boolean }>();

const { t } = useI18n();
const { api } = useSessionStore();
const audio = useAudioStore();
const devices = useDevicesStore();

const { busy, error, run } = useAction();
const choose = (id: string, targets: string[] | null) => run(async () => devices.accept(await api.devices.setAudio(id, { targets })));
const byDefault = computed(() => t('audio.asDefault', { names: audio.defaultTargets.map(audio.nameOf).join(', ') }));
</script>

<template>
  <div v-if="device.audio" class="outputs">
    <TargetChoice
      :label="label"
      :chosen="device.audio.targets"
      :fallback="audio.defaultTargets"
      :fallback-label="byDefault"
      :disabled="busy || disabled"
      @choose="(targets) => choose(device.id, targets)"
    />
    <v-alert v-if="error" type="error" :text="error" />
  </div>
</template>

<style scoped>
.outputs {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
</style>
