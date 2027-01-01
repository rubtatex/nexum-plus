<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../brand/icons.ts';
import { useSafetyStore } from '../stores/safety.ts';

/** One press, no confirmation. It stays active while stopped: pressing again sends the stop again. */
const { t } = useI18n();
const safety = useSafetyStore();

/** What the notice of the page says, in short: a dialog may cover it. A stop that was not sent comes first. */
const state = computed(() => {
  if (safety.stopError || !safety.active) return undefined;
  if (safety.pending) return { text: t('stop.inProgress'), icon: icons.stop };
  return safety.incomplete ? { text: t('stop.incomplete'), icon: icons.warning } : { text: t('stop.stopped'), icon: icons.stop };
});
</script>

<template>
  <!-- Flat by name: a phone app bar would make it a text button. -->
  <v-btn
    v-if="safety.canStop"
    :color="state ? undefined : 'danger'"
    variant="flat"
    :prepend-icon="state?.icon ?? icons.stop"
    :aria-label="state && `${state.text} – ${t('stop.retry')}`"
    class="stop"
    :class="{ 'stop--active': state }"
    @click="safety.stop"
  >
    {{ state?.text ?? (safety.stopError ? t('stop.retry') : t('stop.label')) }}
  </v-btn>
  <v-tooltip v-else :text="t('stop.unavailable')" location="bottom">
    <template #activator="{ props }">
      <!-- A disabled button receives no pointer events: its wrapper carries the tooltip. -->
      <span v-bind="props" tabindex="0" class="wrapper">
        <v-btn color="danger" variant="flat" :prepend-icon="icons.stop" disabled class="stop">{{ t('stop.label') }}</v-btn>
      </span>
    </template>
  </v-tooltip>
</template>

<style scoped>
.wrapper {
  display: inline-flex;
  flex: none;
  border-radius: 10px;
}

.stop {
  flex: none;
  min-height: 48px;
  padding-inline: 20px;
  font-size: 16px;
}

/* The colours the other way round, in both themes: unlike the button at rest, and unlike the disabled one. */
.stop--active {
  border: 2px solid rgb(var(--v-theme-danger));
  background: rgb(var(--v-theme-on-danger));
  color: rgb(var(--v-theme-danger));
  font-weight: 700;
}

/* Inactive, yet still readable and recognisable: a dark red rather than a transparent one. */
.stop.v-btn--disabled {
  opacity: 1;
  background: #6b1a1f !important;
  color: #f0d3d5 !important;
}

@media (width < 840px) {
  .stop {
    min-height: 44px;
    padding-inline: 16px;
    font-size: 15px;
  }
}
</style>
