<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import BrandWordmark from '../../brand/BrandWordmark.vue';
import type { Restart } from '../../stores/restart.ts';

/** Takes the place of the page while the server changes its version. */
defineProps<{ restart: Restart; late: boolean }>();

const { t } = useI18n();
</script>

<template>
  <v-main>
    <div class="restart" role="status">
      <BrandWordmark :size="30" />
      <v-progress-circular indeterminate color="primary" size="44" />
      <h1 class="page-title">{{ t('update.steps.restarting') }}</h1>
      <div class="text-secondary">{{ t('update.release', { version: restart.to }) }}</div>
      <div v-if="late" class="text-warning">{{ t('update.late') }}</div>
    </div>
  </v-main>
</template>

<style scoped>
.restart {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 18px;
  min-height: 100dvh;
  padding: 24px;
  text-align: center;
}
</style>
