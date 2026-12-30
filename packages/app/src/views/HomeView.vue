<script setup lang="ts">
import type { Dashboard } from '@nexumplus/core/api-types';
import { computed, defineAsyncComponent, nextTick, onScopeDispose, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { icons } from '../brand/icons.ts';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import DashboardMenu from '../components/dashboard/DashboardMenu.vue';
import DashboardSections from '../components/dashboard/DashboardSections.vue';
import DashboardTabs from '../components/dashboard/DashboardTabs.vue';
import NoDevice from '../components/device/NoDevice.vue';
import { useAction, useErrorText } from '../composables/action.ts';
import { useAsk } from '../composables/ask.ts';
import { useUnloadWarning } from '../composables/unload.ts';
import { useLayoutEditor } from '../dashboards/editor.ts';
import { devicesOf, presentSections, withKeys } from '../dashboards/layout.ts';
import { needsSelector } from '../dashboards/selection.ts';
import { useDashboardsStore, useLayout } from '../stores/dashboards.ts';
import { deviceTopic, useDevicesStore } from '../stores/devices.ts';
import { useTopics } from '../stores/live.ts';
import { useSessionStore } from '../stores/session.ts';
import { useSetupStore } from '../stores/setup.ts';

/** The dashboard of the address, or the one the account opens on. */
const props = defineProps<{ dashboard?: string }>();

// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- ESLint cannot see the type of .vue files
const DashboardEditor = defineAsyncComponent(() => import('../components/dashboard/DashboardEditor.vue'));

const { t } = useI18n();
const router = useRouter();
const session = useSessionStore();
const devices = useDevicesStore();
const dashboards = useDashboardsStore();
const setup = useSetupStore();
const errorText = useErrorText();
const { busy, error, run } = useAction();
void run(setup.load);

watch(() => props.dashboard, dashboards.show, { immediate: true });
watch(
  () => dashboards.isGone,
  (isGone) => isGone && void router.replace({ name: 'home' }),
  { immediate: true },
);

const { dashboard: layout, error: layoutError, load } = useLayout(() => dashboards.shown);
const info = computed(() => (dashboards.shown === undefined ? undefined : dashboards.infoOf(dashboards.shown)));
const sections = computed(() => presentSections(withKeys(layout.value?.sections ?? []), devices.isShown));

const summary = computed(() => {
  const all = devicesOf(sections.value).map((id) => devices.summaries?.get(id));
  const available = all.filter((device) => device?.available).length;
  const missing = all.length - available;
  return [
    ...(available > 0 ? [t('home.available', available)] : []),
    ...(missing > 0 ? [t('home.unavailable', missing)] : []),
  ].join(', ');
});
/** Nothing to show, and it is known that there is nothing. */
const isEmpty = computed(
  () => dashboards.list?.length === 0 || (layout.value?.sections.every(({ cards }) => cards.length === 0) ?? false),
);

// --- Editing

const editor = useLayoutEditor();
function edit(): void {
  if (layout.value) editor.start(layout.value);
}
async function showCreated(created: Dashboard, isNew: boolean): Promise<void> {
  await router.push({ name: 'dashboard', params: { dashboard: created.id } });
  await nextTick();
  if (isNew && dashboards.shown === created.id) edit();
}

useTopics(() => devicesOf(editor.isActive ? editor.draft : sections.value).map(deviceTopic));

const leaving = useAsk<undefined>();
const mayLose = async () => !editor.isChanged || (await leaving.ask(undefined));
async function cancel(): Promise<void> {
  if (await mayLose()) editor.end();
}
onScopeDispose(
  router.beforeEach(async (to) => {
    // Whoever is signed out has nothing left to save.
    if (!editor.isActive || session.status !== 'signed-in') return true;
    const next = to.name === 'home' ? dashboards.opens : to.name === 'dashboard' ? to.params.dashboard : undefined;
    if (next === editor.id) return true;
    if (!(await mayLose())) return false;
    editor.end();
    return true;
  }),
);
useUnloadWarning(() => editor.isChanged);
</script>

<template>
  <Teleport to="#page-options" defer>
    <DashboardMenu v-if="info && !editor.isActive" :key="info.id" :dashboard="info" @edit="edit" @created="showCreated" />
  </Teleport>

  <v-alert v-if="error" type="error" class="mb-4" :text="error" />
  <div v-if="setup.isUnfinished" class="row-card mb-4">
    <strong class="unfinished">{{ t('setup.unfinished') }}</strong>
    <v-btn :loading="busy" @click="run(setup.skipAll)">{{ t('setup.skip') }}</v-btn>
    <v-btn color="primary" :to="{ name: 'setup' }">{{ t('setup.resume') }}</v-btn>
  </div>

  <DashboardTabs
    v-if="dashboards.list && needsSelector(dashboards.list)"
    :dashboards="dashboards.list"
    :current="dashboards.shown"
  />

  <DashboardEditor v-if="editor.isActive" :key="editor.id" :editor="editor" @cancel="cancel" />
  <NoDevice v-else-if="devices.summaries?.size === 0" />
  <p v-else-if="isEmpty" class="empty">{{ t(dashboards.list?.length === 0 ? 'dashboards.none' : 'dashboards.empty') }}</p>
  <template v-else>
    <p v-if="summary" class="muted mt-0 mb-4">{{ summary }}</p>
    <DashboardSections :key="dashboards.shown" :sections="sections" />
  </template>
  <v-alert v-if="layoutError" type="error" class="mb-4" :text="errorText(layoutError)" />
  <v-btn v-if="layoutError" :prepend-icon="icons.reload" @click="load">{{ t('common.retry') }}</v-btn>
  <v-btn v-else-if="devices.error" :prepend-icon="icons.reload" @click="devices.load">{{ t('common.retry') }}</v-btn>

  <ConfirmDialog
    v-model="leaving.isOpen"
    :title="t('dashboards.discardTitle')"
    :confirm-label="t('dashboards.discard')"
    :action="leaving.confirm"
  />
</template>

<style scoped>
.unfinished {
  flex: 1 1 180px;
}

.empty {
  margin: 0;
  padding: 44px 24px;
  border: 1px dashed rgb(var(--v-theme-outline));
  border-radius: 12px;
  text-align: center;
}
</style>
