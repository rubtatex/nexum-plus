<script setup lang="ts">
import type { Problem } from '@nexumplus/core/api-types';
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { read } from '../../automations/content.ts';
import type { AutomationEditor } from '../../automations/editor.ts';
import { byLine, hasErrors } from '../../automations/problems.ts';
import { icons } from '../../brand/icons.ts';
import { useRuleText } from '../../composables/rule-text.ts';
import ProblemLine from './ProblemLine.vue';
import ReferenceDialog from './ReferenceDialog.vue';

/** The text of an automation, with its line numbers, and what is wrong at the end of each line. */
const props = defineProps<{
  editor: Pick<AutomationEditor, 'text' | 'content' | 'problems' | 'pointed' | 'busy' | 'setText'>;
  /** Of a blueprint, which names no device. */
  blueprint?: boolean;
}>();

const { t } = useI18n();
const say = useRuleText();
const area = useTemplateRef<HTMLTextAreaElement>('area');
const isReferring = ref(false);

const lines = computed(() => props.editor.text.split('\n'));
const problems = computed(() => byLine(props.editor.problems, lines.value.length));
const describe = (problem: Problem) => say.problem(problem, read(props.editor.content, problem.path));
const isMarked = (line: number) => problems.value.has(line);
const severityAt = (line: number) => (hasErrors(problems.value.get(line) ?? []) ? 'error' : 'warning');
const listed = computed(() => [...props.editor.problems].sort((a, b) => (a.line ?? 0) - (b.line ?? 0)));

async function goTo(line: number | null, column: number | null = null): Promise<void> {
  await nextTick();
  if (!area.value || line === null) return;
  const start = lines.value.slice(0, line - 1).reduce((sum, text) => sum + text.length + 1, 0) + Math.max(0, (column ?? 1) - 1);
  area.value.focus({ preventScroll: true });
  area.value.setSelectionRange(start, start);
  area.value.closest('.code')?.querySelectorAll('.line')[line - 1]?.scrollIntoView({ block: 'center' });
}
watch(
  () => props.editor.pointed,
  (pointed) => {
    const first = listed.value.find(({ severity }) => severity === 'error');
    if (pointed > 0 && first) void goTo(first.line, first.column);
  },
  { immediate: true },
);

/** As if it was typed, so that it can be undone. */
function type(text: string): void {
  if (!area.value) return;
  area.value.focus();
  // Nothing else keeps the history of the field.
   
  if (document.execCommand('insertText', false, text)) return;
  area.value.setRangeText(text, area.value.selectionStart, area.value.selectionEnd, 'end');
  props.editor.setText(area.value.value);
}
/** A new line starts under the last one, further in after a colon. */
function onEnter(event: KeyboardEvent): void {
  if (event.isComposing || !area.value) return;
  event.preventDefault();
  const line = area.value.value.slice(0, area.value.selectionStart).split('\n').at(-1) ?? '';
  const indent = /^ */.exec(line)![0];
  type(`\n${indent}${/(?::|\||\{)\s*$/.test(line) ? '  ' : ''}`);
}
</script>

<template>
  <div class="text-editor">
    <v-btn v-if="!blueprint" :prepend-icon="icons.add" :disabled="editor.busy" class="align-self-start" @click="isReferring = true">{{ t('editor.reference') }}</v-btn>
    <div class="code">
      <div class="numbers" aria-hidden="true">
        <div v-for="(_line, index) in lines" :key="index" class="number" :class="isMarked(index + 1) && `number--${severityAt(index + 1)}`">{{ index + 1 }}</div>
      </div>
      <div class="sheet">
        <div class="back" aria-hidden="true">
          <div v-for="(line, index) in lines" :key="index" class="line" :class="isMarked(index + 1) && `line--${severityAt(index + 1)}`">
            <span class="ghost">{{ line || '\u200B' }}</span>
            <span v-if="isMarked(index + 1)" class="message">{{ problems.get(index + 1)!.map((problem) => describe(problem).text).join(', ') }}</span>
          </div>
        </div>
        <textarea
          ref="area"
          :value="editor.text"
          :aria-label="t(blueprint ? 'blueprints.text' : 'editor.code')"
          :disabled="editor.busy"
          class="area"
          wrap="off"
          spellcheck="false"
          autocapitalize="off"
          autocomplete="off"
          autocorrect="off"
          @input="editor.setText(($event.target as HTMLTextAreaElement).value)"
          @keydown.enter.exact="onEnter"
        />
      </div>
    </div>
    <ul v-if="listed.length > 0" class="listed">
      <li v-for="(problem, index) in listed" :key="index">
        <button type="button" class="jump" :disabled="problem.line === null" @click="goTo(problem.line, problem.column)">
          <ProblemLine :severity="problem.severity" v-bind="describe(problem)">
            <template v-if="problem.line !== null">{{ t('automations.line', { line: problem.line }) }}{{ ' \u00B7 ' }}</template>
          </ProblemLine>
        </button>
      </li>
    </ul>
    <ReferenceDialog v-model="isReferring" @choose="(reference) => type(reference)" />
  </div>
</template>

<style scoped>
.text-editor {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* 16 px: below, a phone zooms in as soon as the field takes the focus. */
.code {
  display: flex;
  overflow-x: auto;
  border: 1px solid rgb(var(--v-theme-outline));
  border-radius: 12px;
  background: rgb(var(--v-theme-surface));
  font: 14px/22px ui-monospace, Consolas, Menlo, monospace;
}

.code:focus-within {
  border-color: rgb(var(--v-theme-on-background));
}

.numbers {
  position: sticky;
  z-index: 1;
  left: 0;
  flex: none;
  min-width: 40px;
  padding: 12px 10px 12px 8px;
  background: rgb(var(--v-theme-raised));
  color: rgb(var(--v-theme-muted));
  text-align: right;
  user-select: none;
}

.number--error {
  color: rgb(var(--v-theme-error));
  font-weight: 700;
}

.number--warning {
  color: rgb(var(--v-theme-on-raised));
  font-weight: 700;
}

.sheet {
  position: relative;
  flex: 1 0 auto;
  min-width: 0;
  min-height: 320px;
}

.back {
  padding: 12px 24px 12px 0;
  white-space: pre;
}

.line {
  padding-left: 12px;
  scroll-margin-block: 120px;
}

.line--error {
  background: rgb(var(--v-theme-error), 0.14);
}

.line--warning {
  background: rgb(var(--v-theme-on-surface), 0.06);
}

.ghost {
  visibility: hidden;
}

.message {
  padding-left: 24px;
  font-family: var(--v-font-body);
  font-size: 13px;
}

.line--error .message {
  color: rgb(var(--v-theme-error));
  font-weight: 600;
}

.line--warning .message {
  color: rgb(var(--v-theme-secondary));
}

.area {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  padding: 12px 24px 12px 12px;
  border: 0;
  outline: none;
  background: none;
  color: rgb(var(--v-theme-on-surface));
  font: inherit;
  resize: none;
  white-space: pre;
}

.listed {
  margin: 0;
  padding: 0;
  list-style: none;
}

.jump {
  display: block;
  width: 100%;
  min-height: 44px;
  border: 0;
  background: none;
  text-align: left;
}

@media (width < 840px) {
  .code {
    font-size: 16px;
    line-height: 24px;
  }
}
</style>
