<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { dashboardIcons, icons, type DashboardIcon } from '../brand/icons.ts';

/** One of the icons someone can give a dashboard or an automation, or none. */
defineProps<{ disabled?: boolean }>();
const icon = defineModel<string | null>({ required: true });

const { t } = useI18n();
const choices = [null, ...(Object.keys(dashboardIcons) as DashboardIcon[])];
</script>

<template>
  <div>
    <div class="muted label">{{ t('dashboards.icon') }}</div>
    <div role="radiogroup" :aria-label="t('dashboards.icon')" class="icons">
      <button
        v-for="choice in choices"
        :key="choice ?? ''"
        type="button"
        role="radio"
        :aria-checked="icon === choice"
        :aria-label="t(`dashboards.icons.${choice ?? 'none'}`)"
        :disabled="disabled"
        class="icon"
        :class="{ 'icon--current': icon === choice }"
        @click="icon = choice"
      >
        <v-icon :icon="choice ? dashboardIcons[choice] : icons.refused" size="18" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.label {
  margin-bottom: 6px;
}

.icons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.icon {
  width: 44px;
  height: 44px;
  border: 0;
  border-radius: 10px;
  background: rgb(var(--v-theme-raised));
  color: rgb(var(--v-theme-on-raised));
}

.icon--current {
  background: rgb(var(--v-theme-selected));
  color: rgb(var(--v-theme-accent));
}
</style>
