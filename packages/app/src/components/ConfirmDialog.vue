<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { useAction } from '../composables/action.ts';
import AppDialog from './AppDialog.vue';

/** Asks before an action, and stays open with the reason when it fails. The slot adds what it concerns. */
const props = defineProps<{
  title: string;
  confirmLabel: string;
  action: () => Promise<void> | void;
  /** For what can be undone: neither the red button nor the warning. */
  reversible?: boolean;
  /** The red button all the same. */
  destructive?: boolean;
  /** Something is still to be chosen in the slot. */
  disabled?: boolean;
}>();
const open = defineModel<boolean>({ required: true });

const { t } = useI18n();
const { busy, error, run } = useAction();

async function confirm(): Promise<void> {
  if (await run(async () => props.action())) open.value = false;
}
</script>

<template>
  <AppDialog v-model="open" :title="title" :persistent="busy" @after-leave="error = undefined">
    <slot />
    <p v-if="!reversible" class="ma-0 text-secondary">{{ t('common.irreversible') }}</p>
    <v-alert v-if="error" type="error" :text="error" />
    <template #actions>
      <v-btn :disabled="busy" @click="open = false">{{ t('common.cancel') }}</v-btn>
      <v-btn :color="reversible && !destructive ? 'primary' : 'danger'" :loading="busy" :disabled="disabled" @click="confirm">{{ confirmLabel }}</v-btn>
    </template>
  </AppDialog>
</template>
