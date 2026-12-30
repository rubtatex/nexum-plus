<script setup lang="ts">
import { shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useAction } from '../../composables/action.ts';
import { useDashboardName } from '../../composables/dashboard-name.ts';
import { swap } from '../../dashboards/layout.ts';
import type { DashboardInfo } from '../../dashboards/selection.ts';
import { useDashboardsStore } from '../../stores/dashboards.ts';
import { useSessionStore } from '../../stores/session.ts';
import AppDialog from '../AppDialog.vue';

/** The order of the dashboards, for everyone. */
const open = defineModel<boolean>({ required: true });

const { t } = useI18n();
const { api } = useSessionStore();
const dashboards = useDashboardsStore();
const nameOf = useDashboardName();
const { busy, error, run } = useAction();

const order = shallowRef<DashboardInfo[]>([]);
watch(
  [open, () => (dashboards.list ?? []).map(({ id }) => id).toSorted().join()],
  () => {
    if (!open.value) return;
    order.value = [...(dashboards.list ?? [])];
  },
  { immediate: true },
);

async function submit(): Promise<void> {
  if (await run(async () => void (await api.dashboards.reorder(order.value.map(({ id }) => id))))) open.value = false;
}
</script>

<template>
  <AppDialog v-model="open" :title="t('dashboards.order')" :persistent="busy" @after-leave="error = undefined">
    <ol class="list">
      <li v-for="(dashboard, index) in order" :key="dashboard.id" class="item">
        <span class="item__name">{{ nameOf(dashboard) }}</span>
        <v-btn
          :icon="icons.up"
          :disabled="busy || index === 0"
          :aria-label="t('dashboards.moveUp', { name: nameOf(dashboard) })"
          color="surface-variant"
          size="44"
          @click="order = swap(order, index, -1)"
        />
        <v-btn
          :icon="icons.down"
          :disabled="busy || index === order.length - 1"
          :aria-label="t('dashboards.moveDown', { name: nameOf(dashboard) })"
          color="surface-variant"
          size="44"
          @click="order = swap(order, index, 1)"
        />
      </li>
    </ol>
    <v-alert v-if="error" type="error" :text="error" />
    <template #actions>
      <v-btn :disabled="busy" @click="open = false">{{ t('common.cancel') }}</v-btn>
      <v-btn color="primary" :loading="busy" @click="submit">{{ t('common.save') }}</v-btn>
    </template>
  </AppDialog>
</template>

<style scoped>
.list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 8px 8px 14px;
  border-radius: 10px;
  background: rgb(var(--v-theme-raised));
}

.item__name {
  flex: 1;
  min-width: 0;
  font-weight: 600;
  overflow-wrap: anywhere;
}
</style>
