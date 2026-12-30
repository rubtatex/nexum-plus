<script setup lang="ts">
import { icons } from '../../brand/icons.ts';

/** One thing wrong with an automation. A warning is told apart from what prevents saving. */
defineProps<{ severity: 'error' | 'warning'; text: string; detail?: string | undefined }>();
</script>

<template>
  <div class="problem" :class="`problem--${severity}`" :role="severity === 'error' ? 'alert' : undefined">
    <v-icon :icon="severity === 'error' ? icons.warning : icons.note" size="14" class="icon" />
    <span class="text"><slot />{{ text }}<span v-if="detail" class="detail">{{ detail }}</span></span>
  </div>
</template>

<style scoped>
.problem {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 13px;
}

.problem--error {
  color: rgb(var(--v-theme-error));
  font-weight: 600;
}

.problem--warning {
  color: rgb(var(--v-theme-secondary));
}

.icon {
  flex: none;
  align-self: center;
}

.text {
  min-width: 0;
  overflow-wrap: anywhere;
}

.detail {
  display: block;
  color: rgb(var(--v-theme-muted));
  font-weight: 400;
}
</style>
