<script setup lang="ts">
import type { StoreIntegration } from '@nexumplus/core/api-types';
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import CheckItem from '../CheckItem.vue';
import ConfirmDialog from '../ConfirmDialog.vue';

/** Removes a community integration. What it had configured stays, unless asked otherwise. */
const props = defineProps<{
  integration: StoreIntegration | undefined;
  /** Names of its devices on screen. */
  devices: readonly string[];
  remove: (id: string, entries: 'keep' | 'forget') => Promise<void>;
}>();
const open = defineModel<boolean>({ required: true });

const { t } = useI18n();
const forgets = ref(false);
watch(open, (isOpen) => {
  if (isOpen) forgets.value = false;
});
</script>

<template>
  <ConfirmDialog
    v-model="open"
    :title="t('device.removeTitle', { name: integration?.name ?? '' })"
    :confirm-label="t('common.remove')"
    :action="() => remove(props.integration!.id, forgets ? 'forget' : 'keep')"
    :reversible="!forgets"
    destructive
  >
    <p v-if="devices.length > 0" class="ma-0 text-secondary">{{ devices.join(', ') }}</p>
    <CheckItem v-if="integration?.entries" v-model="forgets" :label="t('store.forget')" :disabled="false" />
  </ConfirmDialog>
</template>
