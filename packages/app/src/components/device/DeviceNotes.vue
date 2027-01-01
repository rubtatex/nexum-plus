<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useSoundFailures } from '../../composables/sound-failures.ts';
import { useErrorText } from '../../composables/action.ts';
import type { DevicePanel } from '../../composables/device-panel.ts';

/**
 * The end of a card: patterns being played, the outputs its last sound failed on, then what was refused. Last, so that nothing appears above a control
 * while it is in use.
 */
const props = defineProps<{
  panel: DevicePanel;
  /** Those the card shows, when it does not show them all. */
  capabilities?: readonly string[];
  /** The card shows several devices. */
  named?: boolean;
}>();

const { t } = useI18n();
const errorText = useErrorText();

const playing = computed(() =>
  props.panel.playing.filter(({ key }) => props.capabilities === undefined || props.capabilities.includes(key)),
);
const silent = useSoundFailures(() => props.panel.state);
const label = (text: string) => (props.named ? `${props.panel.name}, ${text}` : text);
const say = (text: string) => (props.named ? `${props.panel.name}\u00A0: ${text}` : text);
</script>

<template>
  <div v-for="{ key, name } in playing" :key="key" class="playing">
    <v-icon :icon="icons.pattern" size="18" />
    <div class="playing__text">
      <div class="font-weight-bold">{{ label(name) }}</div>
      <div class="muted">{{ t('device.patternPlaying') }}</div>
    </div>
    <v-btn
      color="surface-variant"
      :disabled="panel.disabled || panel.accessTo(key)?.refusal !== null || panel.isEnding"
      :aria-label="t('device.endPatternOf', { name: label(name) })"
      min-height="44"
      @click="panel.endPattern(key)"
    >
      {{ t('device.endPattern') }}
    </v-btn>
  </div>
  <v-alert v-if="silent" type="warning" :text="say(silent)" />
  <v-alert v-if="panel.endingError" type="error" :text="say(panel.endingError)" />

  <div v-if="panel.refusal" class="refusal">
    <v-alert type="error" :text="say(errorText(panel.refusal))">
      <template #append>
        <v-btn
          icon="$close"
          :aria-label="t('common.close')"
          color="warning"
          variant="text"
          @click="panel.note(undefined)"
        />
      </template>
    </v-alert>
  </div>
</template>

<style scoped>
.playing {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 64px;
  padding: 10px 14px;
  border-radius: 10px;
  background: rgb(var(--v-theme-raised));
}

.playing__text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

/* Last, so that no control moves under the finger, and kept in view while the card is taller than the screen. */
.refusal {
  position: sticky;
  z-index: 1;
  bottom: calc(var(--v-layout-bottom, 0px) + 12px);
  border-radius: 12px;
  background: rgb(var(--v-theme-surface));
}
</style>
