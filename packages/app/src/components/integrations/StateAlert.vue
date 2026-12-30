<script setup lang="ts">
/** What is wrong with an integration, cut when its author is wordy, and what can be done about it. */
defineProps<{ text: string; action?: string | undefined; disabled?: boolean; loading?: boolean }>();
const emit = defineEmits<{ act: [] }>();
</script>

<template>
  <v-alert type="warning">
    <div class="state">
      <span class="text">{{ text }}</span>
      <v-btn v-if="action" color="surface-variant" :disabled="disabled" :loading="loading" @click="emit('act')">
        {{ action }}
      </v-btn>
    </div>
  </v-alert>
</template>

<style scoped>
/* In a column, Vuetify would give all alerts one height and cut what does not fit. */
.v-alert {
  flex: none;
}

.v-alert :deep(.v-alert__prepend) {
  align-self: center;
}

.state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.text {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 6;
  line-clamp: 6;
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
