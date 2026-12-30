<script setup lang="ts">
import type { Discovery } from '@nexumplus/core/api-types';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useAction } from '../../composables/action.ts';
import { parseDiscovery, type DiscoveredItem } from '../../integrations/discovery.ts';
import { useIntegrationsStore } from '../../stores/integrations.ts';
import { useTopic } from '../../stores/live.ts';
import { useSessionStore } from '../../stores/session.ts';
import { useTranslationsStore } from '../../stores/translations.ts';

/** What is around, and what to do with it. The server scans for as long as this is shown. */
const props = defineProps<{
  /** Does not list apart what is ignored. */
  hideIgnored?: boolean;
}>();
const emit = defineEmits<{
  add: [integration: string, item: string];
  /** How many can be enabled, added or ignored. */
  pending: [count: number];
}>();

const { t, te } = useI18n();
const { api } = useSessionStore();
const integrations = useIntegrationsStore();
const translations = useTranslationsStore();
const { busy, error, run } = useAction();

const topic = useTopic('discovery');
const discovery = computed(() => parseDiscovery(topic.value));
const items = computed(() => discovery.value.items.filter(({ status }) => status !== 'ignored'));
watch(
  () => items.value.filter(({ status }) => status === 'new').length,
  (count) => emit('pending', count),
  { immediate: true },
);

const ignored = ref<Discovery['items']>([]);
const showIgnored = ref(false);
const keepIgnored = (answer: Discovery) => {
  ignored.value = answer.items.filter(({ status }) => status === 'ignored');
};
if (!props.hideIgnored) void run(async () => keepIgnored(await api.discovery.list()));

const setIgnored = (id: string, isIgnored: boolean) =>
  run(async () => keepIgnored(await api.discovery.setIgnored(id, isIgnored)));

/** What is being enabled, for its button alone to show it. */
const enabling = ref<string>();
async function enable(id: string): Promise<void> {
  enabling.value = id;
  await run(() => integrations.setEnabled(id, true));
  enabling.value = undefined;
}

function iconOf(source: string): string {
  if (/usb|serial/.test(source)) return icons.cable;
  if (/net|mdns|lan/.test(source)) return icons.network;
  return icons.radio;
}

const failedSources = computed(() =>
  discovery.value.failed.map((source) => (te(`discovery.sources.${source}`) ? t(`discovery.sources.${source}`) : source)),
);

/** What gives no name bears the one of the integration that knows it. */
const nameOf = ({ name, claims: [claim] }: Pick<DiscoveredItem, 'name' | 'claims'>): string =>
  claim ? translations.of(claim.integration).text(name) : name;

const claimText = ({ claims }: DiscoveredItem): string =>
  claims.map(({ integration }) => integrations.nameOf(integration)).join(', ');
</script>

<template>
  <div class="list">
    <div v-for="item in items" :key="item.id" class="row-card item">
      <div class="tile"><v-icon :icon="iconOf(item.source)" /></div>
      <div class="item__text">
        <div class="font-weight-bold">{{ nameOf(item) }}</div>
        <div class="muted">{{ claimText(item) }}</div>
      </div>
      <span v-if="item.status === 'configured'" class="with-icon text-accent">
        <v-icon :icon="icons.confirmed" size="14" />{{ t('discovery.added') }}
      </span>
      <div v-else class="buttons">
        <v-btn :disabled="busy" @click="setIgnored(item.id, true)">{{ t('discovery.ignore') }}</v-btn>
        <template v-for="{ integration, enabled } in item.claims" :key="integration">
          <v-btn v-if="enabled" color="primary" :disabled="busy" @click="emit('add', integration, item.id)">
            {{
              item.claims.length > 1
                ? t('discovery.addWith', { name: integrations.nameOf(integration) })
                : t('common.add')
            }}
          </v-btn>
          <v-btn
            v-else
            color="primary"
            :disabled="busy && enabling !== integration"
            :loading="enabling === integration"
            @click="enable(integration)"
          >
            {{ t('discovery.enable', { name: integrations.nameOf(integration) }) }}
          </v-btn>
        </template>
      </div>
    </div>

    <p v-if="items.length === 0 && !discovery.scanning" class="ma-0 text-secondary">{{ t('discovery.nothing') }}</p>
    <p v-if="discovery.scanning" class="muted with-icon ma-0">
      <v-progress-circular indeterminate size="14" width="2" />{{ t('discovery.scanning') }}
    </p>
    <v-alert
      v-if="discovery.failed.length > 0"
      type="warning"
      :text="t('discovery.failed', { sources: failedSources.join(', ') })"
    />
    <v-alert v-if="error" type="error" :text="error" />

    <template v-if="!hideIgnored && ignored.length > 0">
      <v-btn
        variant="text"
        color="secondary"
        class="align-self-start"
        :aria-expanded="showIgnored"
        @click="showIgnored = !showIgnored"
      >
        {{ t('discovery.ignored', { count: ignored.length }) }}
      </v-btn>
      <template v-if="showIgnored">
        <div v-for="item in ignored" :key="item.id" class="row-card item">
          <div class="item__text">{{ nameOf(item) }}</div>
          <v-btn :disabled="busy" @click="setIgnored(item.id, false)">{{ t('discovery.unignore') }}</v-btn>
        </div>
      </template>
    </template>
  </div>
</template>

<style scoped>
.list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.item__text {
  flex: 1 1 160px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

@media (width < 840px) {
  .buttons {
    flex: 1 1 100%;
  }

  .buttons > * {
    flex: 1 1 auto;
  }
}
</style>
