<script setup lang="ts">
import { shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { AUTOMATION_LIMITS } from '@nexumplus/core/api-limits';
import type { EditorStart } from '../automations/editor.ts';
import { icons } from '../brand/icons.ts';
import AutomationForm from '../components/automation/AutomationForm.vue';
import { useAction } from '../composables/action.ts';
import { useAutomations } from '../stores/automations.ts';
import { useSessionStore } from '../stores/session.ts';

/** Changes the automation of the address, or makes one: from nothing, from another, or from a blueprint. */
const props = defineProps<{ id?: string; kind?: 'rules' | 'script' | 'blueprint'; copyOf?: string | undefined; blueprint?: string | undefined }>();

const { t } = useI18n();
const { api } = useSessionStore();
useAutomations();
const { error, run } = useAction();

const start = shallowRef<EditorStart>();
const SCRIPT = 'uses:\n  drives: []\nscript: |\n  ';

async function open(): Promise<void> {
  const { id, kind, copyOf } = props;
  start.value = undefined;
  await run(async () => {
    const source = id ?? copyOf;
    if (source === undefined && kind === 'blueprint') {
      const blueprint = props.blueprint ?? '';
      start.value = { text: `blueprint: ${JSON.stringify(blueprint)}\nwith: {}\n`, content: { blueprint, with: {} }, blank: true };
      return;
    }
    if (source === undefined) {
      start.value =
        kind === 'script'
          ? { text: SCRIPT, content: undefined, blank: true }
          : { text: 'actions: []\n', content: { actions: [] }, blank: true };
      return;
    }
    const automation = await api.automations.read(source);
    const { name, icon, enabled, starters, content } = automation;
    const text = automation.text ?? '';
    start.value =
      id === undefined
        ? { name: t('roleList.copyOf', { name }).slice(0, AUTOMATION_LIMITS.nameLength), text, content: content ?? undefined, settings: { icon, enabled, starters } }
        : { automation, text, content: content ?? undefined };
  });
}
watch(() => [props.id, props.kind, props.copyOf, props.blueprint], open, { immediate: true });
</script>

<template>
  <AutomationForm v-if="start" :start="start" />
  <template v-else-if="error">
    <v-alert type="error" class="my-4" :text="error" />
    <v-btn :prepend-icon="icons.reload" @click="open">{{ t('common.retry') }}</v-btn>
  </template>
</template>
