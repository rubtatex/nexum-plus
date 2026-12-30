<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { useAction } from '../../composables/action.ts';
import { useOutcomeText } from '../../composables/update-text.ts';
import { useUpdateStore } from '../../stores/update.ts';

/** What became of the last change of version, until someone who may update says they have read it. */
const { t } = useI18n();
const update = useUpdateStore();
const outcomeText = useOutcomeText();
const { busy, error, run } = useAction();
</script>

<template>
  <v-alert v-if="update.outcome" :type="update.outcome.result === 'done' ? 'success' : 'warning'" class="outcome">
    <div class="row">
      <span class="text">{{ outcomeText(update.outcome) }}</span>
      <v-btn color="surface-variant" :loading="busy" @click="run(update.noteOutcomeRead)">{{ t('common.close') }}</v-btn>
    </div>
    <details v-if="update.outcome.message">
      <summary>{{ t('update.details') }}</summary>
      <div class="message">{{ update.outcome.message }}</div>
    </details>
    <div v-if="error">{{ error }}</div>
  </v-alert>
</template>

<style scoped>
/* In a column, Vuetify would give all alerts one height and cut what does not fit. */
.outcome {
  flex: none;
}

/* Vuetify keeps the icon in the first of two rows. */
.outcome :deep(.v-alert__prepend) {
  grid-row: 1 / -1;
  align-self: center;
}

.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.text {
  flex: 1 1 200px;
  min-width: 0;
  overflow-wrap: anywhere;
}

summary {
  min-height: 44px;
  line-height: 44px;
  cursor: pointer;
}

.message {
  max-height: 160px;
  overflow-wrap: anywhere;
  overflow-y: auto;
  white-space: pre-wrap;
}
</style>
