<script setup lang="ts">
import { AUTOMATION_LIMITS } from '@nexumplus/core/api-limits';
import { computed, onScopeDispose, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { useAutomationEditor, type EditorMode, type EditorStart } from '../../automations/editor.ts';
import { icons } from '../../brand/icons.ts';
import { useErrorText } from '../../composables/action.ts';
import { useAsk } from '../../composables/ask.ts';
import { useOwnerText } from '../../composables/owner-text.ts';
import { useUnloadWarning } from '../../composables/unload.ts';
import { useAutomationsStore } from '../../stores/automations.ts';
import { useLiveStore } from '../../stores/live.ts';
import { useSessionStore } from '../../stores/session.ts';
import ConfirmDialog from '../ConfirmDialog.vue';
import LabeledField from '../LabeledField.vue';
import RulesEditor from './RulesEditor.vue';
import TextEditor from './TextEditor.vue';

/** An automation being written. Nothing is sent before "Save". */
const props = defineProps<{ start: EditorStart }>();

const { t } = useI18n();
const router = useRouter();
const session = useSessionStore();
const live = useLiveStore();
const automations = useAutomationsStore();
const errorText = useErrorText();
const ownerText = useOwnerText();

const editor = useAutomationEditor(props.start);
const info = computed(() => editor.base && automations.infoOf(editor.base.id));

/** Saving again, even the same text, is how someone takes an automation over. */
const changesOwner = computed(() => editor.base?.owner.userId !== session.user?.id || editor.base?.owner.token !== null);

const count = (wanted: 'error' | 'warning') => editor.problems.filter(({ severity }) => severity === wanted).length;
const modes = computed(() =>
  (['visual', 'text'] as const).map((value) => ({ value, icon: value === 'visual' ? icons.order : icons.script, title: t(`editor.${value}`) })),
);
const isShowing = ref(false);
async function show(mode: EditorMode): Promise<void> {
  isShowing.value = true;
  await editor.show(mode);
  isShowing.value = false;
}

const isNameMissing = ref(false);
watch(
  () => editor.name,
  () => (isNameMissing.value = false),
);
async function save(): Promise<void> {
  if (editor.isNew && editor.name.trim() === '') {
    isNameMissing.value = true;
    document.getElementById('automation-name')?.focus();
    return;
  }
  const saved = await editor.save();
  if (saved) await router.replace({ name: 'automation', params: { id: saved.id } });
}

const leaving = useAsk<undefined>();
onScopeDispose(
  router.beforeEach(async () => {
    // Whoever is signed out has nothing left to save.
    if (!editor.isChanged || session.status !== 'signed-in') return true;
    return leaving.ask(undefined);
  }),
);
useUnloadWarning(() => editor.isChanged);

const cancel = () =>
  void router.push(editor.base && !editor.isGone ? { name: 'automation', params: { id: editor.base.id } } : { name: 'automations' });
</script>

<template>
  <div class="form">
    <div class="top">
      <LabeledField v-if="editor.isNew" :label="t('fields.name')" class="name">
        <v-text-field
          id="automation-name"
          v-model="editor.name"
          :aria-label="t('fields.name')"
          :maxlength="AUTOMATION_LIMITS.nameLength"
          :error-messages="isNameMissing ? [t('rules.required')] : []"
          :disabled="editor.busy"
          hide-details="auto"
          autocomplete="off"
        />
      </LabeledField>
      <div v-if="!editor.isScript" class="modes" role="group" :aria-label="t('editor.view')">
        <v-btn
          v-for="{ value, icon, title } in modes"
          :key="value"
          :prepend-icon="icon"
          :color="editor.mode === value ? 'selected' : 'raised'"
          :class="{ 'text-accent': editor.mode === value }"
          :aria-pressed="editor.mode === value"
          :disabled="editor.busy || isShowing || (editor.mode !== value && !editor.canShow[value])"
          @click="show(value)"
        >
          {{ title }}
        </v-btn>
      </div>
    </div>

    <RulesEditor v-if="editor.mode === 'visual'" :editor="editor" />
    <TextEditor v-else :editor="editor" />

    <div class="bar">
      <div v-if="editor.theirs" role="alert" class="notice">
        <span class="notice__text">{{ t('errors.content_changed') }} {{ ownerText(editor.theirs.owner) }}</span>
        <v-btn @click="editor.takeTheirs">{{ t('editor.takeTheirs') }}</v-btn>
        <v-btn @click="editor.keepMine">{{ t('editor.keepMine') }}</v-btn>
      </div>
      <div v-else-if="editor.isGone" role="alert" class="notice">{{ t('errors.unknown_automation') }}</div>
      <v-alert v-if="editor.error" type="error" :text="errorText(editor.error)" />
      <div class="actions">
        <div class="muted states">
          <span v-if="editor.base">{{ ownerText(editor.base.owner) }}</span>
          <span v-if="changesOwner">{{ t('automations.afterSave') }}</span>
          <span v-if="info?.running" class="text-warning font-weight-bold">{{ t('automations.stopsOnSave') }}</span>
          <button v-if="count('error') > 0" type="button" class="count text-warning font-weight-bold" @click="editor.pointed += 1">
            {{ t('editor.problems', count('error')) }}
          </button>
          <span v-if="count('warning') > 0">{{ t('editor.warnings', count('warning')) }}</span>
        </div>
        <v-btn :disabled="editor.busy" @click="cancel">{{ t('common.cancel') }}</v-btn>
        <v-btn
          color="primary"
          :loading="editor.busy"
          :disabled="editor.theirs !== undefined || live.isOffline || (!editor.isNew && !editor.isGone && !editor.isChanged && !changesOwner)"
          @click="save"
        >
          {{ t('common.save') }}
        </v-btn>
      </div>
    </div>

    <ConfirmDialog
      v-model="leaving.isOpen"
      :title="t('editor.discardTitle')"
      :confirm-label="t('editor.discard')"
      :action="leaving.confirm"
      reversible
    />
  </div>
</template>

<style scoped>
.form {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.top {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 12px;
}

.top > .name:first-child {
  flex: 1 1 260px;
  margin: 0;
}

.modes {
  display: flex;
  gap: 8px;
}

/* At hand wherever one is on the page, above the bar of a phone. */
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
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.states {
  display: flex;
  flex: 1 1 200px;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 14px;
}

.count {
  min-height: 44px;
  border: 0;
  background: none;
  text-decoration: underline;
}

.notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: rgb(var(--v-theme-warning));
  font-weight: 600;
}

.notice__text {
  flex: 1 1 200px;
}

@media (width < 840px) {
  .states {
    flex-basis: 100%;
  }
}
</style>
