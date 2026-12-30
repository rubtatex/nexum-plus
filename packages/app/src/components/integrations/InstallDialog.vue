<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useErrorText } from '../../composables/action.ts';
import { useFormat } from '../../composables/format.ts';
import { useNow } from '../../composables/now.ts';
import { usePreviewFlow } from '../../integrations/preview-flow.ts';
import { useCatalogStore } from '../../stores/catalog.ts';
import { useSessionStore } from '../../stores/session.ts';
import { useTranslationsStore } from '../../stores/translations.ts';
import AppDialog from '../AppDialog.vue';
import DownloadBar from '../DownloadBar.vue';
import LabeledField from '../LabeledField.vue';
import PreviewDetails from './PreviewDetails.vue';

/** Downloads an integration, shows what it is, and installs it once confirmed. Without `wanted`, asks for its address. */
const props = defineProps<{ wanted: { id: string; name: string } | undefined }>();
const emit = defineEmits<{ installed: [] }>();
const open = defineModel<boolean>({ required: true });

/** What is wrong with the address itself. */
const ADDRESS_ERRORS: ReadonlySet<string> = new Set(['invalid_repository', 'unknown_repository']);

const { t } = useI18n();
const format = useFormat();
const catalog = useCatalogStore();
const translations = useTranslationsStore();
const errorText = useErrorText();
const { preview, error, isDownloading, isInstalling, start, confirm, expire, leave, reset } = usePreviewFlow(useSessionStore().api);

const address = ref('');
const begin = () => start(props.wanted ? { id: props.wanted.id } : { repository: address.value.trim() });

watch(open, (isOpen) => {
  if (!isOpen) {
    leave();
    return;
  }
  reset();
  address.value = '';
  if (props.wanted) void begin();
});
watch(address, () => (error.value = undefined));
onScopeDispose(leave);

const now = useNow(() => open.value && preview.value !== undefined);
watch(now, (moment) => {
  if (preview.value && moment >= Date.parse(preview.value.expiresAt)) expire();
});

function submit(): void {
  if (address.value.trim() !== '' && !isDownloading.value) void begin();
}

async function install(): Promise<void> {
  if (!(await confirm())) return;
  open.value = false;
  emit('installed');
}

const title = computed(() => {
  if (preview.value) {
    const { action, integration } = preview.value;
    // In the chosen language when it is already here, as on the page behind.
    return t(`store.titles.${action}`, { name: translations.of(integration.id).text(integration.name) });
  }
  return props.wanted?.name ?? t('store.addByAddress');
});

const message = computed(() => {
  if (!error.value) return undefined;
  const until = catalog.status?.rateLimitedUntil;
  return error.value.code === 'rate_limited' && until
    ? t('store.waitUntil', { time: format.hour(until) })
    : errorText(error.value);
});
const isAboutAddress = computed(() => !props.wanted && ADDRESS_ERRORS.has(error.value?.code ?? ''));
</script>

<template>
  <AppDialog v-model="open" :title="title" persistent>
    <v-form v-if="!wanted && !preview" id="store-address" @submit.prevent="submit">
      <LabeledField v-slot="{ id }" :label="t('store.address')">
        <v-text-field
          :id="id"
          v-model="address"
          :placeholder="t('store.addressExample')"
          :error-messages="isAboutAddress ? message : undefined"
          :readonly="isDownloading"
          maxlength="200"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          autofocus
          hide-details="auto"
        />
      </LabeledField>
    </v-form>
    <DownloadBar v-if="isDownloading" :label="t('store.downloading')" :download="catalog.download" />
    <PreviewDetails v-if="preview" :preview="preview" />
    <v-alert v-if="message && !isAboutAddress" type="error" :text="message" />
    <template #actions>
      <v-btn :disabled="isInstalling" @click="open = false">{{ t('common.cancel') }}</v-btn>
      <v-btn v-if="preview" color="primary" :loading="isInstalling" @click="install">{{ t(`store.${preview.action}`) }}</v-btn>
      <v-btn v-else-if="!wanted" type="submit" form="store-address" color="primary" :disabled="address.trim() === ''" :loading="isDownloading">
        {{ t('common.continue') }}
      </v-btn>
      <v-btn v-else-if="error" color="primary" @click="begin">{{ t('common.retry') }}</v-btn>
    </template>
  </AppDialog>
</template>
