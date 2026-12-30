<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';

defineProps<{ available: boolean }>();
const { t } = useI18n();
</script>

<template>
  <span v-if="available" class="mark" role="img" :aria-label="t('device.available')">
    <span class="dot" /><span class="mark__text">{{ t('device.available') }}</span>
  </span>
  <span v-else class="mark mark--off">
    <v-icon :icon="icons.unreachable" size="14" />{{ t('device.unavailable') }}
  </span>
</template>

<style scoped>
.mark {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 7px;
  color: rgb(var(--v-theme-secondary));
  font-size: 13px;
  white-space: nowrap;
}

.mark--off {
  color: rgb(var(--v-theme-warning));
  font-weight: 600;
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 4px;
  background: rgb(var(--v-theme-primary));
}

@media (width < 840px) {
  .mark__text {
    display: none;
  }
}
</style>
