<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useAction } from '../../composables/action.ts';
import { useFormat } from '../../composables/format.ts';
import { useNow } from '../../composables/now.ts';
import { usePageVisible } from '../../composables/on-screen.ts';
import { useUpdateErrorText } from '../../composables/update-text.ts';
import { useCatalogStore } from '../../stores/catalog.ts';
import { useUpdate } from '../../stores/update.ts';
import DownloadBar from '../DownloadBar.vue';
import MoreMenu from '../MoreMenu.vue';
import ReleaseNotes from '../ReleaseNotes.vue';
import OutcomeNotice from './OutcomeNotice.vue';
import ReturnDialog from './ReturnDialog.vue';
import UpdateDialog from './UpdateDialog.vue';

/** The version of the server, the later one when there is one, and what can be done about it. */
defineProps<{ nodeVersion: string | undefined }>();

const { t } = useI18n();
const format = useFormat();
const update = useUpdate();
const catalog = useCatalogStore();
const errorText = useUpdateErrorText();
const { busy, error, run } = useAction();

const status = computed(() => update.status);
const isByHand = computed(() => status.value?.installation === 'hand');

// The server does not say when the wait is over.
const isVisible = usePageVisible();
const limit = computed(() => status.value?.rateLimitedUntil ?? null);
const now = useNow(() => limit.value !== null && isVisible.value);
const isWaiting = computed(() => limit.value !== null && Date.parse(limit.value) > now.value);
/** What kept the last check from telling anything. A wait that is over is no problem any more. */
const problem = computed(() => {
  const code = status.value?.checkError;
  return code && code !== 'rate_limited' ? errorText({ code, message: code }) : undefined;
});

/** As the topic says it: what the answer described may be of another moment. */
const available = computed(() => {
  const found = update.read?.available;
  return found && found.version === status.value?.available ? found : undefined;
});
/** The version to install before the latest one. */
const first = computed(() => (available.value && available.value.next !== available.value.version ? available.value.next : null));
const mayInstall = computed(() => update.mayUpdate && !isByHand.value && !update.isWorking && !catalog.isWorking);

const isInstalling = ref(false);
const wanted = ref('');
function install(version: string): void {
  wanted.value = version;
  isInstalling.value = true;
}
const isReturning = ref(false);
const previous = computed(() => update.read?.previous ?? undefined);
</script>

<template>
  <v-card class="card">
    <div class="head">
      <h2 class="card-title">{{ t('update.title') }}</h2>
      <MoreMenu v-if="update.mayUpdate && status" :label="t('update.actions')">
        <v-list-item :prepend-icon="icons.reload" :title="t('update.check')" :disabled="busy || status.checking" @click="run(update.check)" />
        <v-list-item
          :prepend-icon="icons.daily"
          :title="t('store.automatic')"
          :disabled="busy"
          @click="run(() => update.setAutomatic(!status!.automatic))"
        >
          <template v-if="status.automatic" #append>
            <v-icon :icon="icons.selected" color="accent" size="16" :aria-label="t('common.yes')" />
          </template>
        </v-list-item>
        <v-list-item
          v-if="previous && !isByHand"
          :prepend-icon="icons.goBack"
          :title="t('store.goBack', { version: previous.version })"
          :disabled="update.isWorking || catalog.isWorking"
          @click="isReturning = true"
        />
      </MoreMenu>
    </div>

    <OutcomeNotice />
    <v-alert v-if="error" type="error" :text="error" />
    <v-alert v-if="update.error && !update.read" type="error" :text="errorText(update.error)" />

    <template v-if="status">
      <div class="row">
        <span>{{ t('store.installedVersion') }}</span><span class="number">{{ status.version }}</span>
      </div>
      <div v-if="isByHand" class="muted">{{ t('update.byHand') }}</div>
      <div class="muted check" role="status">
        <span v-if="status.checking" class="with-icon">
          <v-progress-circular indeterminate size="14" width="2" />{{ t('store.checking') }}
        </span>
        <span v-else-if="isWaiting" class="with-icon text-warning">
          <v-icon :icon="icons.pending" size="14" />{{ t('store.waitUntil', { time: format.hour(limit!) }) }}
        </span>
        <span v-else-if="problem" class="with-icon text-warning"><v-icon :icon="icons.warning" size="14" />{{ problem }}</span>
        <span v-else>
          {{ status.checkedAt ? t('store.checkedAt', { date: format.dateTime(status.checkedAt) }) : t('store.neverChecked') }}
        </span>
      </div>

      <DownloadBar v-if="status.step && !isInstalling" :label="t(`update.steps.${status.step}`)" :download="status.download" />
      <div v-else-if="status.settling" class="with-icon muted" role="status">
        <v-progress-circular indeterminate size="14" width="2" />{{ t('update.settling') }}
      </div>

      <section v-if="available" class="available">
        <h3 class="version with-icon text-accent"><v-icon :icon="icons.update" size="16" />{{ t('update.release', { version: available.version }) }}</h3>
        <div class="muted metas">
          <span v-if="available.publishedAt">{{ format.date(available.publishedAt) }}</span>
          <span v-if="available.size !== null">{{ format.bytes(available.size) }}</span>
        </div>
        <ReleaseNotes :key="available.version" :notes="available.notes" />
        <template v-if="!isByHand">
          <div v-if="first" class="text-warning">{{ t('update.first', { version: first }) }}</div>
          <div v-else-if="available.obstacle" class="with-icon text-warning">
            <v-icon :icon="icons.warning" size="14" />{{ t(`update.obstacles.${available.obstacle}`) }}
          </div>
          <div v-if="update.mayUpdate && catalog.isWorking" class="muted" role="status">{{ t('update.errors.store_busy') }}</div>
          <v-btn
            v-if="update.mayUpdate && available.next"
            color="primary"
            class="align-self-end"
            :disabled="!mayInstall"
            @click="install(available.next)"
          >
            {{ first ? t('update.install', { version: first }) : t('store.install') }}
          </v-btn>
        </template>
      </section>
    </template>

    <template v-if="update.mayUpdate">
      <UpdateDialog v-model="isInstalling" :version="wanted" :node-version="nodeVersion" />
      <ReturnDialog v-if="previous" v-model="isReturning" :version="previous.version" />
    </template>
  </v-card>
</template>

<style scoped>
.card {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 18px;
}

.head,
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.row {
  align-items: baseline;
  color: rgb(var(--v-theme-secondary));
}

.number {
  color: rgb(var(--v-theme-on-surface));
  font-size: 17px;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
}

.check {
  margin-top: -10px;
}

.available {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 16px;
  border-top: 1px solid rgb(var(--v-theme-surface-variant));
}

.version {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
}

.metas {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
}
</style>
