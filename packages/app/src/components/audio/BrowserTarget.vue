<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAudioStore } from '../../stores/audio.ts';
import { useSoundStore } from '../../stores/sound.ts';
import CheckItem from '../CheckItem.vue';

/** This browser among the outputs to tick, even before it is one: ticking it turns its sound on. */
const props = defineProps<{ chosen: readonly string[]; disabled: boolean }>();
const emit = defineEmits<{ tick: [id: string, isWanted: boolean] }>();

const { t } = useI18n();
const audio = useAudioStore();
const sound = useSoundStore();

const id = computed(() => (sound.isOn && sound.client !== undefined ? `client:${sound.client}` : undefined));
const isTicked = computed(() => id.value !== undefined && props.chosen.includes(id.value));

/** Ticked, but not an output the server knows yet. */
const isJoining = ref(false);
const joined = computed(() => {
  if (!isJoining.value || props.disabled) return undefined;
  return audio.outputs.find((output) => output.id === id.value && output.available)?.id;
});
watch(joined, (output) => {
  if (output === undefined) return;
  isJoining.value = false;
  emit('tick', output, true);
});
// The server refused it: the notice says why.
watch(
  () => sound.isOn,
  (isOn) => {
    if (!isOn) isJoining.value = false;
  },
);

function tick(isWanted: boolean): void {
  if (!isWanted) {
    isJoining.value = false;
    if (id.value !== undefined) emit('tick', id.value, false);
    return;
  }
  // From this click, which browsers require.
  sound.set(true);
  isJoining.value = true;
}
</script>

<template>
  <CheckItem
    :label="t('audio.browser')"
    :model-value="isTicked || isJoining"
    :disabled="disabled || isJoining || (isTicked && chosen.length === 1)"
    @update:model-value="tick"
  />
</template>
