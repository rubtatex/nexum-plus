<script setup lang="ts">
import type { Dashboard } from '@nexumplus/core/api-types';
import { computed, defineAsyncComponent, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useAction } from '../../composables/action.ts';
import { useDashboardName } from '../../composables/dashboard-name.ts';
import { needsSelector, type DashboardInfo } from '../../dashboards/selection.ts';
import { useDashboardsStore } from '../../stores/dashboards.ts';
import { useSessionStore } from '../../stores/session.ts';
import ConfirmDialog from '../ConfirmDialog.vue';
import MoreMenu from '../MoreMenu.vue';

/** What can be done with the dashboard on screen, and with all of them. Nothing at all without anything to offer. */
const props = defineProps<{ dashboard: DashboardInfo }>();
const emit = defineEmits<{ edit: []; created: [dashboard: Dashboard, isEmpty: boolean] }>();

// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- ESLint cannot see the type of .vue files
const DashboardDialog = defineAsyncComponent(() => import('./DashboardDialog.vue'));
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- ESLint cannot see the type of .vue files
const OrderDialog = defineAsyncComponent(() => import('./OrderDialog.vue'));

const { t } = useI18n();
const { api } = useSessionStore();
const dashboards = useDashboardsStore();
const nameOf = useDashboardName();

const isOneOfSeveral = computed(() => needsSelector(dashboards.list ?? []));

const opening = useAction();
const openHere = () => opening.run(async () => void (await api.dashboards.openOn(props.dashboard.id)));

const mode = ref<'settings' | 'copy' | 'new'>();
const isDescribing = ref(false);
function describe(next: 'settings' | 'copy' | 'new'): void {
  mode.value = next;
  isDescribing.value = true;
}

const isOrdering = ref(false);
const wasOrdering = ref(false);
function reorder(): void {
  wasOrdering.value = isOrdering.value = true;
}

const isResetting = ref(false);
async function reset(): Promise<void> {
  const { id, revision } = props.dashboard;
  dashboards.accept(await api.dashboards.setLayout(id, { revision, sections: null }));
}

const isDeleting = ref(false);
</script>

<template>
  <MoreMenu v-if="dashboards.mayEdit || isOneOfSeveral" :label="t('dashboards.actions')" plain>
    <template v-if="dashboards.mayEdit">
      <v-list-item :prepend-icon="icons.edit" :title="t('common.edit')" @click="emit('edit')" />
      <v-list-item :prepend-icon="icons.settings" :title="t('dashboards.settings')" @click="describe('settings')" />
      <v-list-item :prepend-icon="icons.copy" :title="t('roleList.copy')" @click="describe('copy')" />
      <v-list-item
        v-if="!dashboard.automatic"
        :prepend-icon="icons.automatic"
        :title="t('dashboards.reset')"
        @click="isResetting = true"
      />
      <v-list-item
        v-if="isOneOfSeveral"
        :prepend-icon="icons.delete"
        :title="t('common.delete')"
        @click="isDeleting = true"
      />
    </template>
    <v-list-item v-if="isOneOfSeveral" :prepend-icon="icons.opening" :title="t('dashboards.openHere')" @click="openHere">
      <template v-if="dashboards.opens === dashboard.id" #append>
        <v-icon :icon="icons.selected" color="accent" size="16" :aria-label="t('common.yes')" />
      </template>
    </v-list-item>
    <template v-if="dashboards.mayEdit">
      <v-divider class="my-2" />
      <v-list-item :prepend-icon="icons.add" :title="t('dashboards.new')" @click="describe('new')" />
      <v-list-item v-if="isOneOfSeveral" :prepend-icon="icons.order" :title="t('dashboards.order')" @click="reorder" />
    </template>
  </MoreMenu>

  <DashboardDialog
    v-if="mode"
    v-model="isDescribing"
    :mode="mode"
    :dashboard="dashboard"
    @created="(made) => emit('created', made, mode === 'new')"
  />
  <OrderDialog v-if="wasOrdering" v-model="isOrdering" />
  <ConfirmDialog
    v-model="isResetting"
    :title="t('dashboards.resetTitle', { name: nameOf(dashboard) })"
    :confirm-label="t('dashboards.reset')"
    :action="reset"
  />
  <ConfirmDialog
    v-model="isDeleting"
    :title="t('users.deleteTitle', { name: nameOf(dashboard) })"
    :confirm-label="t('common.delete')"
    :action="() => api.dashboards.delete(dashboard.id)"
  />
  <v-snackbar
    :model-value="opening.error.value !== undefined"
    :text="opening.error.value"
    @update:model-value="opening.error.value = undefined"
  />
</template>
