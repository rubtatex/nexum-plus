<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import BrandWordmark from '../brand/BrandWordmark.vue';
import PreferencesMenu from './PreferencesMenu.vue';

/** Language, administrator, sound, name, integrations. */
const SETUP_STEPS = 5;

/** The number of a step of the guided setup is shown above the title. */
defineProps<{ title: string; step?: number; wide?: boolean; hideLanguage?: boolean }>();
const { t } = useI18n();
</script>

<template>
  <v-main>
    <div class="page">
      <div class="column" :class="{ 'column--wide': wide }">
        <slot name="above" />
        <v-card class="card">
          <div class="d-flex align-center justify-space-between ga-3 mb-6">
            <BrandWordmark :size="27" />
            <PreferencesMenu :hide-language="hideLanguage" />
          </div>
          <p v-if="step" class="muted ma-0">{{ t('setup.step', { step, count: SETUP_STEPS }) }}</p>
          <h1 class="page-title title">{{ title }}</h1>
          <slot />
        </v-card>
      </div>
    </div>
  </v-main>
</template>

<style scoped>
.page {
  display: grid;
  grid-template-columns: 100%;
  place-items: center;
  min-height: 100dvh;
  padding: 16px;
}

.column {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 420px;
  max-width: 100%;
}

.column--wide {
  width: 560px;
}

.card {
  padding: 24px;
}

.title {
  margin-bottom: 20px;
  font-size: 24px;
}
</style>
