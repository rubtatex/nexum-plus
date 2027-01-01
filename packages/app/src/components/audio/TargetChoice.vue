<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { EVERY_CLIENT, useAudioStore } from '../../stores/audio.ts';
import { useSoundStore } from '../../stores/sound.ts';
import CheckItem from '../CheckItem.vue';
import LabeledField from '../LabeledField.vue';
import BrowserTarget from './BrowserTarget.vue';

/** Where something is heard: as someone else decides, or on the outputs ticked here. */
const props = defineProps<{
  label: string;
  /** Null when nothing was chosen. */
  chosen: readonly string[] | null;
  /** Where it is heard then, which a choice starts from. */
  fallback: readonly string[];
  fallbackLabel: string;
  disabled: boolean;
  /** Offers this browser, whether or not its sound is on. */
  withBrowser?: boolean;
}>();
const emit = defineEmits<{ choose: [targets: string[] | null] }>();

const { t } = useI18n();
const audio = useAudioStore();
const sound = useSoundStore();

const modes = computed(() => [
  { value: false, title: props.fallbackLabel },
  { value: true, title: t('audio.chosen') },
]);

const items = computed(() =>
  audio.outputs
    .filter(({ id }) => !props.withBrowser || id !== `client:${sound.client}`)
    .map(({ id, name, available }) => ({ id, label: available ? name : `${name}, ${t('audio.away')}` })),
);

const isTicked = (id: string) => props.chosen?.includes(id) === true;
function tick(id: string, isWanted: boolean): void {
  const others = (props.chosen ?? []).filter((target) => target !== id);
  emit('choose', isWanted ? [...others, id] : others);
}
</script>

<template>
  <LabeledField v-slot="{ id }" :label="label">
    <v-select
      :id="id"
      :model-value="chosen !== null"
      :items="modes"
      :disabled="disabled"
      hide-details
      @update:model-value="(isOwn: boolean) => emit('choose', isOwn ? [...fallback] : null)"
    />
  </LabeledField>
  <div v-if="chosen" role="group" :aria-label="label">
    <!-- The last one stays: a sound is heard somewhere. -->
    <CheckItem
      :label="audio.nameOf(EVERY_CLIENT)"
      :model-value="isTicked(EVERY_CLIENT)"
      :disabled="disabled || (chosen.length === 1 && isTicked(EVERY_CLIENT))"
      @update:model-value="(isWanted) => tick(EVERY_CLIENT, isWanted)"
    />
    <BrowserTarget v-if="withBrowser" :chosen="chosen" :disabled="disabled" @tick="tick" />
    <CheckItem
      v-for="item in items"
      :key="item.id"
      :label="item.label"
      :model-value="isTicked(item.id)"
      :disabled="disabled || (chosen.length === 1 && isTicked(item.id))"
      @update:model-value="(isWanted) => tick(item.id, isWanted)"
    />
  </div>
</template>
