<script setup lang="ts">
import { nextTick, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { dashboardIcon } from '../../brand/icons.ts';
import { useDashboardName } from '../../composables/dashboard-name.ts';
import type { DashboardInfo } from '../../dashboards/selection.ts';

/** Leads from one dashboard to another. On a phone, the row slides sideways. */
const props = defineProps<{ dashboards: readonly DashboardInfo[]; current: string | undefined }>();

const { t } = useI18n();
const nameOf = useDashboardName();
const row = useTemplateRef<HTMLElement>('row');

watch(
  () => props.current,
  async () => {
    await nextTick();
    const tab = row.value?.querySelector<HTMLElement>('[aria-current]');
    // Not `scrollIntoView`, which would move the page too.
    if (row.value && tab) row.value.scrollLeft = tab.offsetLeft - (row.value.clientWidth - tab.offsetWidth) / 2;
  },
  { immediate: true },
);
</script>

<template>
  <nav ref="row" class="tabs" :aria-label="t('dashboards.title')">
    <router-link
      v-for="dashboard in dashboards"
      :key="dashboard.id"
      :to="{ name: 'dashboard', params: { dashboard: dashboard.id } }"
      class="tab"
      :class="{ 'tab--current': dashboard.id === current }"
      :aria-current="dashboard.id === current ? 'page' : undefined"
    >
      <v-icon v-if="dashboardIcon(dashboard.icon)" :icon="dashboardIcon(dashboard.icon)" size="16" />{{ nameOf(dashboard) }}
    </router-link>
  </nav>
</template>

<style scoped>
.tabs {
  position: relative;
  display: flex;
  gap: 6px;
  margin-bottom: 16px;
  overflow-x: auto;
  scrollbar-width: none;
}

.tab {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  max-width: 240px;
  min-height: 44px;
  overflow: hidden;
  padding: 0 14px;
  border-radius: 10px;
  color: rgb(var(--v-theme-secondary));
  font-weight: 500;
  text-decoration: none;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tab:hover {
  background: rgb(var(--v-theme-raised));
}

.tab--current,
.tab--current:hover {
  background: rgb(var(--v-theme-selected));
  color: rgb(var(--v-theme-accent));
  font-weight: 700;
}

/* The row is cut by an edge: an outline outside of a tab would be too. */
.tab:focus-visible {
  outline-offset: -2px;
}

/* From one edge of the screen to the other, so that a tab that is cut says there are more. */
@media (width < 840px) {
  .tabs {
    margin-inline: -16px;
    padding-inline: 16px;
  }
}
</style>
