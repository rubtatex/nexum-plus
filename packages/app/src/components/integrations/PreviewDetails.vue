<script setup lang="ts">
import type { StorePreview } from '@nexumplus/core/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useFormat } from '../../composables/format.ts';
import ReleaseNotes from '../ReleaseNotes.vue';
import SourceMark from './SourceMark.vue';

/** What is about to be installed. The names and the notes are the words of its author: text, and nothing else. */
const props = defineProps<{ preview: StorePreview }>();

const { t, te } = useI18n();
const format = useFormat();

const sourceName = (source: string) => (te(`discovery.sources.${source}`) ? t(`discovery.sources.${source}`) : source);
const asks = computed(() => {
  const { transports, cards, discovery } = props.preview.asks;
  return [
    { label: t('store.asks.transports'), values: transports.map((transport) => t(`store.transports.${transport}`)) },
    { label: t('store.asks.discovery'), values: discovery.map(sourceName) },
    { label: t('store.asks.cards'), values: cards },
  ].filter(({ values }) => values.length > 0);
});

const warnings = computed(() => {
  const { listedRepository, formerRepository, enabled, action } = props.preview;
  return [
    ...(listedRepository ? [t('store.listedElsewhere', { repository: listedRepository })] : []),
    ...(formerRepository ? [t('store.formerRepository', { repository: formerRepository })] : []),
    ...(enabled && action === 'update' ? [t('store.devicesStop')] : []),
  ];
});
</script>

<template>
  <div class="details">
    <dl>
      <div>
        <dt>{{ t('system.version') }}</dt>
        <dd>{{ preview.integration.version }}</dd>
      </div>
      <div v-if="preview.installedVersion && preview.installedVersion !== preview.integration.version">
        <dt>{{ t('store.installedVersion') }}</dt>
        <dd>{{ preview.installedVersion }}</dd>
      </div>
      <div>
        <dt>{{ t('store.repository') }}</dt>
        <dd>
          <a :href="`https://github.com/${preview.repository}`" target="_blank" rel="noopener noreferrer">{{ preview.repository }}</a>
        </dd>
      </div>
      <div>
        <dt>{{ t('store.source') }}</dt>
        <dd><SourceMark :listed="preview.listed" /></dd>
      </div>
      <div v-if="preview.release.publishedAt">
        <dt>{{ t('store.published') }}</dt>
        <dd>{{ format.date(preview.release.publishedAt) }}</dd>
      </div>
      <div>
        <dt>{{ t('store.size') }}</dt>
        <dd>{{ format.bytes(preview.size) }}</dd>
      </div>
      <div v-for="{ label, values } in asks" :key="label">
        <dt>{{ label }}</dt>
        <dd>{{ values.join(', ') }}</dd>
      </div>
    </dl>
    <ReleaseNotes :notes="preview.release.notes" />
    <v-alert v-for="warning in warnings" :key="warning" type="warning" :text="warning" />
    <p class="ma-0 font-weight-bold">{{ t('store.rights') }}</p>
  </div>
</template>

<style scoped>
.details {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
  overflow-wrap: anywhere;
}

dl {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
}

dl > div {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
}

dt {
  flex: none;
  max-width: 50%;
  color: rgb(var(--v-theme-muted));
}

dd {
  min-width: 0;
  max-height: 9em;
  margin: 0;
  overflow-y: auto;
  text-align: end;
}

a {
  color: rgb(var(--v-theme-accent));
}
</style>
