<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { icons } from '../brand/icons.ts';
import { useSafetyStore } from '../stores/safety.ts';

/** One press, no confirmation. It stays active while stopped: pressing again sends the stop again. */
const { t } = useI18n();
const safety = useSafetyStore();
</script>

<template>
  <!-- Flat by name: a phone app bar would make it a text button. -->
  <v-btn v-if="safety.canStop" color="danger" variant="flat" :prepend-icon="icons.stop" class="stop" @click="safety.stop">
    {{ safety.stopError ? t('stop.retry') : t('stop.label') }}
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
