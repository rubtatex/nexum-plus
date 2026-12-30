<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useSessionStore } from '../../stores/session.ts';

const { t } = useI18n();
const session = useSessionStore();
</script>

<template>
  <div class="empty">
    <p class="ma-0">{{ t('home.empty') }}</p>
    <v-btn
      v-if="session.can('integrations.manage')"
      color="primary"
      :prepend-icon="icons.add"
      :to="{ name: 'integrations' }"
    >
      {{ t('home.add') }}
    </v-btn>
  </div>
</template>

<style scoped>
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  padding: 44px 24px;
  border: 1px dashed rgb(var(--v-theme-outline));
  border-radius: 12px;
  text-align: center;
}
</style>
