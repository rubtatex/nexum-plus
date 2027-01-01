<script setup lang="ts">
import type { BlueprintDetails } from '@nexumplus/core/api-types';
import { shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../brand/icons.ts';
import BlueprintForm from '../components/blueprints/BlueprintForm.vue';
import { useAction } from '../composables/action.ts';
import { useSessionStore } from '../stores/session.ts';

/** Changes the blueprint of the address, or makes one. */
const props = defineProps<{ id?: string }>();

const { t } = useI18n();
const { api } = useSessionStore();
const { error, run } = useAction();

const NEW = "blueprint:\n  name: ''\n  kind: automation\n  inputs: {}\nactions: []\n";
const start = shallowRef<{ blueprint?: BlueprintDetails; text: string }>();
async function open(): Promise<void> {
  const { id } = props;
  start.value = undefined;
  if (id === undefined) {
    start.value = { text: NEW };
    return;
  }
  await run(async () => {
    const blueprint = await api.blueprints.read(id);
    if (id === props.id) start.value = { blueprint, text: blueprint.text };
  });
}
watch(() => props.id, open, { immediate: true });
</script>

<template>
  <BlueprintForm v-if="start" :blueprint="start.blueprint" :text="start.text" />
  <template v-else-if="error">
    <v-alert type="error" class="my-4" :text="error" />
    <v-btn :prepend-icon="icons.reload" @click="open">{{ t('common.retry') }}</v-btn>
  </template>
</template>
