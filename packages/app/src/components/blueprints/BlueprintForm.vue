<script setup lang="ts">
import type { BlueprintDetails } from '@nexumplus/core/api-types';
import { onScopeDispose, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { useBlueprintEditor } from '../../blueprints/editor.ts';
import { useAction } from '../../composables/action.ts';
import { useAsk } from '../../composables/ask.ts';
import { useUnloadWarning } from '../../composables/unload.ts';
import { useBlueprintsStore } from '../../stores/blueprints.ts';
import { useLiveStore } from '../../stores/live.ts';
import { useSessionStore } from '../../stores/session.ts';
import TextEditor from '../automation/TextEditor.vue';
import ConfirmDialog from '../ConfirmDialog.vue';
import BlueprintChangesDialog from './BlueprintChangesDialog.vue';

/** A blueprint being written. One that exists is only changed once what that does to its automations was shown. */
const props = defineProps<{ blueprint?: BlueprintDetails | undefined; text: string }>();

const { t } = useI18n();
const router = useRouter();
const session = useSessionStore();
const live = useLiveStore();
const blueprints = useBlueprintsStore();
const { busy, error, run } = useAction();

const editor = useBlueprintEditor(props.text);
if (props.blueprint) editor.problems = props.blueprint.problems;

const isSaved = ref(false);
const isComparing = ref(false);
const wasComparing = ref(false);
async function leaveTo(id: string): Promise<void> {
  isSaved.value = true;
  await router.replace({ name: 'blueprint', params: { id } });
}
async function save(): Promise<void> {
  await run(async () => {
    editor.busy = true;
    try {
      if (!(await editor.settle())) return;
      if (props.blueprint) {
        wasComparing.value = isComparing.value = true;
        return;
      }
      const { id } = await session.api.blueprints.create(editor.text);
      void blueprints.load();
      await leaveTo(id);
    } finally {
      editor.busy = false;
    }
  });
}

const isUnsaved = () => editor.isChanged && !isSaved.value;
const leaving = useAsk<undefined>();
onScopeDispose(router.beforeEach(async () => (!isUnsaved() || session.status !== 'signed-in' ? true : leaving.ask(undefined))));
useUnloadWarning(isUnsaved);

const cancel = () => void router.push(props.blueprint ? { name: 'blueprint', params: { id: props.blueprint.id } } : { name: 'blueprints' });
</script>

<template>
  <div class="form">
    <TextEditor :editor="editor" blueprint />
    <div class="bar">
      <v-alert v-if="error" type="error" :text="error" />
      <div class="actions">
        <v-btn :disabled="busy" @click="cancel">{{ t('common.cancel') }}</v-btn>
        <v-btn color="primary" :loading="busy" :disabled="live.isOffline || (blueprint !== undefined && !editor.isChanged)" @click="save">{{ t('common.save') }}</v-btn>
      </div>
    </div>
    <BlueprintChangesDialog v-if="blueprint && wasComparing" v-model="isComparing" :blueprint="blueprint" :text="editor.text" @saved="({ id }) => leaveTo(id)" />
    <ConfirmDialog v-model="leaving.isOpen" :title="t('editor.discardTitle')" :confirm-label="t('editor.discard')" :action="leaving.confirm" reversible />
  </div>
</template>

<style scoped>
.form {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.bar {
  position: sticky;
  z-index: 2;
  bottom: calc(var(--v-layout-bottom, 0px) + 12px);
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px;
  border: 1px solid rgb(var(--v-theme-outline));
  border-radius: 14px;
  background: rgb(var(--v-theme-surface));
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
