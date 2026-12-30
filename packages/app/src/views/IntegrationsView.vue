<script setup lang="ts">
import type { Entry, StoreIntegration } from '@nexumplus/core/api-types';
import { computed, onScopeDispose, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { ApiError } from '../api/client.ts';
import { icons } from '../brand/icons.ts';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import DiscoveryList from '../components/integrations/DiscoveryList.vue';
import FlowDialog from '../components/integrations/FlowDialog.vue';
import InstallDialog from '../components/integrations/InstallDialog.vue';
import IntegrationCard from '../components/integrations/IntegrationCard.vue';
import RemoveDialog from '../components/integrations/RemoveDialog.vue';
import StoreStatus from '../components/integrations/StoreStatus.vue';
import MoreMenu from '../components/MoreMenu.vue';
import { useAction, useErrorText } from '../composables/action.ts';
import { useBrokenText } from '../composables/broken-text.ts';
import { useIntegrationErrorText } from '../composables/integration-error.ts';
import { useCatalog } from '../stores/catalog.ts';
import { useDevicesStore } from '../stores/devices.ts';
import { useIntegrationsStore } from '../stores/integrations.ts';
import { useUpdateStore } from '../stores/update.ts';

/** How often an entry being set up is looked at again: there is no topic for entries. */
const SETTING_UP_MS = 2_000;

const { t } = useI18n();
const devices = useDevicesStore();
const store = useIntegrationsStore();
const catalog = useCatalog();
const update = useUpdateStore();

const { busy, error, run } = useAction();

const errorText = useErrorText();
const integrationErrorText = useIntegrationErrorText();
const brokenText = useBrokenText();
const loadError = ref<string>();
async function refresh(): Promise<void> {
  try {
    await store.load();
    loadError.value = undefined;
  } catch (caught) {
    if (!(caught instanceof ApiError)) throw caught;
    loadError.value = errorText(caught);
  }
}
void refresh();

// An entry may be set up, removed or disabled from another browser, and an integration installed or updated.
watch([() => [...(devices.summaries?.keys() ?? [])].join(), () => catalog.revision], refresh);
const timer = setInterval(() => {
  if (store.entries.some(({ status }) => status === 'setting_up')) void refresh();
}, SETTING_UP_MS);
onScopeDispose(() => clearInterval(timer));

const isAdding = ref(false);
const adding = ref<{ integration: { id: string; name: string }; discovered: string | undefined }>();
function add(id: string, discovered?: string): void {
  adding.value = { integration: { id, name: store.nameOf(id) }, discovered };
  isAdding.value = true;
}

/** What is being changed, for its button alone to show it. */
const changing = ref<string>();
async function change(id: string, work: () => Promise<void>): Promise<void> {
  changing.value = id;
  await run(work);
  changing.value = undefined;
}

/** The list says so at once, without waiting for the topic. */
async function setEnabled(id: string, enabled: boolean): Promise<void> {
  await store.setEnabled(id, enabled);
  await catalog.load();
}

const disabling = ref<StoreIntegration>();
const isDisabling = ref(false);
function toggle(integration: StoreIntegration): void {
  const { id, enabled } = integration;
  if (enabled && devicesOf(({ integration: owner }) => owner === id).length > 0) {
    disabling.value = integration;
    isDisabling.value = true;
  } else {
    void change(id, () => setEnabled(id, !enabled));
  }
}

/** What the store is to install or update. Undefined to ask for an address. */
const wanted = ref<{ id: string; name: string }>();
const isInstalling = ref(false);
function install(integration?: StoreIntegration): void {
  wanted.value = integration && { id: integration.id, name: integration.name };
  isInstalling.value = true;
}
const refreshAll = async () => void (await Promise.all([catalog.load(), refresh()]));

/** The integration that a question of the store is about. */
const subject = ref<StoreIntegration>();
const previousVersion = ref('');
const isGoingBack = ref(false);
function askToGoBack(integration: StoreIntegration, version: string): void {
  subject.value = integration;
  previousVersion.value = version;
  isGoingBack.value = true;
}
const isUninstalling = ref(false);
function askToUninstall(integration: StoreIntegration): void {
  subject.value = integration;
  isUninstalling.value = true;
}
const isCleaning = ref(false);
function askToClean(integration: StoreIntegration): void {
  subject.value = integration;
  isCleaning.value = true;
}
async function uninstall(id: string, entries: 'keep' | 'forget'): Promise<void> {
  await catalog.remove(id, entries);
  await refresh();
}
const subjectDevices = computed(() => devicesOf(({ integration }) => integration === subject.value?.id));

const CHECKING = 'check';
const check = () => change(CHECKING, catalog.check);

const removing = ref<Entry>();
const isRemoving = ref(false);
function askToRemove(entry: Entry): void {
  removing.value = entry;
  isRemoving.value = true;
}

function devicesOf(owned: (device: { integration: string; entry: string }) => boolean): string[] {
  return devices.list.filter(owned).map(({ name }) => name);
}
const disabledDevices = computed(() => devicesOf(({ integration }) => integration === disabling.value?.id));
const removedDevices = computed(() => devicesOf(({ entry }) => entry === removing.value?.id));

const missingOf = (entry: Entry): number =>
  entry.devices.filter((id) => devices.summaries?.get(id)?.available === false).length;

/** The store also knows those that cannot be used, or are no longer here. */
const ownerOf = ({ integration }: Entry) =>
  [...catalog.catalog.present, ...catalog.catalog.available].find(({ id }) => id === integration);
/** Its integration was removed: installing it again brings it back. */
const isDormant = (entry: Entry) => ownerOf(entry)?.version === null;
function entryErrorText(entry: Entry, message: string): string {
  const owner = ownerOf(entry);
  if (owner?.broken && owner.source !== 'official') return brokenText(owner.broken);
  return integrationErrorText(entry.integration, { code: entry.errorCode, message });
}
function describe(entry: Entry): string {
  if (isDormant(entry)) return t('store.notInstalled');
  if (entry.status !== 'ready') return t(`entries.${entry.status}`);
  const missing = missingOf(entry);
  const count = t('entries.devices', entry.devices.length);
  return missing > 0 ? `${count}, ${t('entries.missing', missing)}` : count;
}
const groups = computed(() =>
  [
    { title: t('integrations.catalog'), integrations: catalog.catalog.present },
    { title: t('store.available'), integrations: catalog.catalog.available },
  ].filter(({ integrations }) => integrations.length > 0),
);
const isAutomatic = computed(() => catalog.status?.automatic === true);
const shownError = computed(() => error.value ?? loadError.value ?? (catalog.error && errorText(catalog.error)));
const needsAttention = (entry: Entry) => !isDormant(entry) && (entry.status === 'failed' || missingOf(entry) > 0);
</script>

<template>
  <Teleport to="#page-options" defer>
    <MoreMenu v-if="catalog.mayInstall" :label="t('store.actions')" plain>
      <v-list-item :prepend-icon="icons.add" :title="t('store.addByAddress')" :disabled="update.isWorking" @click="install()" />
      <v-list-item
        :prepend-icon="icons.reload"
        :title="t('store.check')"
        :disabled="busy || catalog.status?.checking === true"
        @click="check"
      />
      <v-list-item
        v-if="catalog.status"
        :prepend-icon="icons.daily"
        :title="t('store.automatic')"
        :disabled="busy"
        @click="run(() => catalog.setAutomatic(!isAutomatic))"
      >
        <template v-if="isAutomatic" #append>
          <v-icon :icon="icons.selected" color="accent" size="16" :aria-label="t('common.yes')" />
        </template>
      </v-list-item>
    </MoreMenu>
  </Teleport>

  <div class="page">
    <div class="top">
      <v-alert v-if="shownError" type="error" :text="shownError" />
      <div v-if="update.isWorking" class="with-icon muted" role="status">
        <v-progress-circular indeterminate size="14" width="2" />{{ t('errors.update_in_progress') }}
      </div>
      <StoreStatus v-if="catalog.status" :status="catalog.status" :may-check="catalog.mayInstall" :busy="busy" @check="check" />
    </div>

    <section>
      <h2 class="card-title">{{ t('discovery.title') }}</h2>
      <DiscoveryList @add="add" />
    </section>

    <section v-if="store.entries.length > 0">
      <h2 class="card-title">{{ t('entries.title') }}</h2>
      <div v-for="entry in store.entries" :key="entry.id" class="row-card">
        <div class="tile" :class="{ 'text-warning': needsAttention(entry) }">
          <v-icon :icon="needsAttention(entry) ? icons.warning : icons.devices" />
        </div>
        <div class="entry__text">
          <div class="font-weight-bold">{{ entry.title }}</div>
          <div class="muted metas">
            <span>{{ ownerOf(entry)?.name ?? store.nameOf(entry.integration) }}</span>
            <span :class="{ 'text-warning': needsAttention(entry) }">{{ describe(entry) }}</span>
          </div>
          <div v-if="entry.error && !isDormant(entry)" class="muted text-warning">
            {{ entryErrorText(entry, entry.error) }}
          </div>
        </div>
        <v-btn
          v-if="!isDormant(entry)"
          :icon="icons.reload"
          :aria-label="t('entries.reload', { name: entry.title })"
          :disabled="entry.status === 'disabled' || (busy && changing !== entry.id)"
          :loading="changing === entry.id"
          size="44"
          @click="change(entry.id, () => store.reloadEntry(entry.id))"
        />
        <v-btn
          :icon="icons.delete"
          :aria-label="t('entries.remove', { name: entry.title })"
          size="44"
          @click="askToRemove(entry)"
        />
      </div>
    </section>

    <section v-for="{ title, integrations } in groups" :key="title">
      <h2 class="card-title">{{ title }}</h2>
      <div class="catalog">
        <IntegrationCard
          v-for="integration in integrations"
          :key="integration.id"
          :integration="integration"
          :may-install="catalog.mayInstall"
          :busy="busy"
          :server-changing="update.isWorking"
          :changing="changing === integration.id"
          @toggle="toggle(integration)"
          @add="add(integration.id)"
          @install="install(integration)"
          @go-back="(version) => askToGoBack(integration, version)"
          @remove="askToUninstall(integration)"
          @clean="askToClean(integration)"
          @check="check"
        />
      </div>
    </section>

    <FlowDialog
      v-model="isAdding"
      :integration="adding?.integration"
      :discovered="adding?.discovered"
      @created="refresh"
    />
    <ConfirmDialog
      v-model="isDisabling"
      :title="t('integrations.disableTitle', { name: disabling?.name ?? '' })"
      :confirm-label="t('integrations.disable')"
      :action="() => setEnabled(disabling!.id, false)"
      reversible
    >
      <p class="ma-0 text-secondary">{{ disabledDevices.join(', ') }}</p>
    </ConfirmDialog>
    <ConfirmDialog
      v-model="isRemoving"
      :title="t('device.removeTitle', { name: removing?.title ?? '' })"
      :confirm-label="t('common.remove')"
      :action="() => store.removeEntry(removing!.id)"
    >
      <p v-if="removedDevices.length > 0" class="ma-0 text-secondary">{{ removedDevices.join(', ') }}</p>
    </ConfirmDialog>
    <InstallDialog v-model="isInstalling" :wanted="wanted" @installed="refreshAll" />
    <ConfirmDialog
      v-model="isGoingBack"
      :title="t('store.goBackTitle', { name: subject?.name ?? '', version: previousVersion })"
      :confirm-label="t('store.goBackConfirm')"
      :action="() => catalog.goBack(subject!.id, previousVersion)"
      reversible
    >
      <p v-if="subject?.enabled && subject.broken === null" class="ma-0 text-secondary">{{ t('store.devicesStop') }}</p>
    </ConfirmDialog>
    <RemoveDialog v-model="isUninstalling" :integration="subject" :devices="subjectDevices" :remove="uninstall" />
    <ConfirmDialog
      v-model="isCleaning"
      :title="t('store.cleanTitle', { name: subject?.name ?? '' })"
      :confirm-label="t('common.delete')"
      :action="() => catalog.remove(subject!.id, 'keep')"
    />
  </div>
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  gap: 30px;
}

.top {
  display: flex;
  flex-direction: column;
  margin-bottom: -18px;
}

section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.entry__text {
  flex: 1 1 160px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.metas {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
}

.catalog {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr));
  gap: 16px;
}
</style>
