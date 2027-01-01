<script setup lang="ts">
import type { StoreIntegration } from '@nexumplus/core/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useErrorText } from '../../composables/action.ts';
import { useBrokenText } from '../../composables/broken-text.ts';
import { offersOf } from '../../integrations/catalog.ts';
import MoreMenu from '../MoreMenu.vue';
import SourceMark from './SourceMark.vue';
import StateAlert from './StateAlert.vue';

/** One integration, whether it is here or only in the store. Its name and description are the words of its author. */
const props = defineProps<{
  integration: StoreIntegration;
  mayInstall: boolean;
  /** Something is being changed on the page. */
  busy: boolean;
  /** So is the version of the server: nothing of the store meanwhile. */
  serverChanging?: boolean;
  /** This one is. */
  changing: boolean;
}>();
const emit = defineEmits<{
  toggle: [];
  add: [];
  /** Installs, updates or repairs: the preview tells which. */
  install: [];
  goBack: [version: string];
  remove: [];
  clean: [];
  check: [];
}>();

const { t } = useI18n();
const errorText = useErrorText();
const brokenText = useBrokenText();

const offers = computed(() => offersOf(props.integration, props.mayInstall));
const isCommunity = computed(() => props.integration.source !== 'official');
const isLocked = computed(() => props.busy || props.integration.operation !== null);
const isStoreLocked = computed(() => isLocked.value || props.serverChanging);

const isKept = computed(() => props.integration.version === null && props.integration.entries > 0);
const hasFoot = computed(() => props.integration.operation !== null || offers.value.use || offers.value.install || isKept.value);
const fix = computed(() => {
  if (offers.value.repair) return { label: t('store.repair'), act: () => emit('install') };
  if (offers.value.clean) return { label: t('store.clean'), act: () => emit('clean') };
  return undefined;
});
</script>

<template>
  <article class="integration" :aria-label="integration.name">
    <div class="head">
      <div class="tile"><v-icon :icon="icons.integrations" /></div>
      <h3 class="name">{{ integration.name }}</h3>
      <MoreMenu v-if="offers.remove" :label="t('store.actionsOf', { name: integration.name })" :disabled="isStoreLocked">
        <v-list-item v-if="offers.update" :prepend-icon="icons.update" :title="t('store.update')" @click="emit('install')" />
        <v-list-item
          v-if="offers.goBack"
          :prepend-icon="icons.goBack"
          :title="t('store.goBack', { version: offers.goBack })"
          @click="emit('goBack', offers.goBack)"
        />
        <v-list-item :prepend-icon="icons.delete" :title="t('common.remove')" @click="emit('remove')" />
      </MoreMenu>
    </div>
    <div v-if="isCommunity" class="muted metas">
      <SourceMark :listed="integration.source === 'listed'" />
      <span v-if="integration.version">{{ t('store.version', { version: integration.version }) }}</span>
      <span>{{ integration.repository }}</span>
    </div>
    <p v-if="integration.description" class="description text-secondary">{{ integration.description }}</p>

    <StateAlert v-if="integration.error" :text="t('integrations.failed', { message: integration.error })" />
    <StateAlert v-if="integration.broken" :text="brokenText(integration.broken)" :action="fix?.label" :disabled="isStoreLocked" @act="fix?.act()" />
    <StateAlert
      v-if="integration.failure"
      :text="t('store.givenUp', { version: integration.failure.version, message: integration.failure.message })"
    />
    <StateAlert
      v-if="integration.checkError"
      :text="t('store.checkFailed', { reason: errorText({ code: integration.checkError, message: integration.checkError, refusal: undefined }) })"
      :action="mayInstall ? t('common.retry') : undefined"
      :disabled="isLocked"
      @act="emit('check')"
    />
    <div v-if="integration.updateAvailable" class="update">
      <span class="with-icon text-accent">
        <v-icon :icon="icons.update" size="14" />{{ t('store.updateAvailable', { version: integration.availableVersion ?? '' }) }}
      </span>
      <v-btn v-if="offers.update" color="primary" :disabled="isStoreLocked" @click="emit('install')">{{ t('store.update') }}</v-btn>
    </div>

    <v-btn
      v-if="integration.issuesUrl"
      class="report"
      variant="text"
      color="secondary"
      :prepend-icon="icons.bug"
      :href="integration.issuesUrl"
      target="_blank"
      rel="noopener noreferrer"
      :aria-label="t('store.reportBugOf', { name: integration.name })"
    >
      {{ t('store.reportBug') }}
    </v-btn>

    <div v-if="hasFoot" class="foot">
      <span v-if="integration.operation" class="with-icon muted" role="status">
        <v-progress-circular indeterminate size="14" width="2" />{{ t(`store.operations.${integration.operation}`) }}
      </span>
      <template v-else-if="offers.use">
        <span v-if="integration.enabled" class="with-icon text-accent">
          <v-icon :icon="icons.confirmed" size="14" />{{ t('integrations.enabled') }}
        </span>
        <span v-else class="muted">{{ t('integrations.disabled') }}</span>
      </template>
      <span v-else-if="isKept" class="muted">
        {{ t('store.kept', integration.entries) }}
      </span>
      <div v-if="offers.use || offers.install" class="buttons">
        <template v-if="offers.use">
          <v-btn :disabled="isLocked && !changing" :loading="changing" @click="emit('toggle')">
            {{ integration.enabled ? t('integrations.disable') : t('integrations.enable') }}
          </v-btn>
          <v-btn
            v-if="integration.enabled"
            color="primary"
            :disabled="integration.error !== null || integration.operation !== null"
            @click="emit('add')"
          >
            {{ t('home.add') }}
          </v-btn>
        </template>
        <v-btn
          v-if="offers.install"
          color="primary"
          :disabled="isStoreLocked"
          :aria-label="t('store.installOf', { name: integration.name })"
          @click="emit('install')"
        >
          {{ t('store.install') }}
        </v-btn>
      </div>
    </div>
  </article>
</template>

<style scoped>
.integration {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding: 18px;
  border-radius: 12px;
  background: rgb(var(--v-theme-surface));
  overflow-wrap: anywhere;
}

.head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.name,
.description {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  margin: 0;
}

.name {
  flex: 1;
  min-width: 0;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  font-size: 17px;
  font-weight: 700;
}

.description {
  -webkit-line-clamp: 6;
  line-clamp: 6;
}

.metas {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
}

.metas > * {
  min-width: 0;
}

/* Its text starts where the others do. */
.report {
  align-self: flex-start;
  margin: -6px 0 -6px -16px;
}

.update,
.foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.foot {
  margin-top: auto;
}

.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.buttons:only-child {
  margin-left: auto;
}
</style>
