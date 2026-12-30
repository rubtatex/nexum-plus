<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../brand/icons.ts';

/** The words of whoever published a version: text, and nothing else. Nothing when there are none. */
const props = defineProps<{ notes: string }>();

/** Longer notes are folded. */
const SHORT = { characters: 300, lines: 6 };

const { t } = useI18n();
const text = computed(() => props.notes.trim());
const isShort = computed(() => text.value.length <= SHORT.characters && text.value.split('\n').length <= SHORT.lines);
</script>

<template>
  <details v-if="text" :open="isShort">
    <summary class="summary"><v-icon :icon="icons.unfold" size="14" class="summary__icon" />{{ t('store.notes') }}</summary>
    <div class="notes" tabindex="0" role="region" :aria-label="t('store.notes')">{{ text }}</div>
  </details>
</template>

<style scoped>
.summary {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  font-weight: 700;
  cursor: pointer;
  list-style: none;
}

.summary::-webkit-details-marker {
  display: none;
}

details:not([open]) .summary__icon {
  transform: rotate(-90deg);
}

.notes {
  max-height: 220px;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgb(var(--v-theme-raised));
  overflow-wrap: anywhere;
  overflow-y: auto;
  white-space: pre-wrap;
}
</style>
