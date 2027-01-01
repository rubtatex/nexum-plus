import type { Problem } from '@nexumplus/core/api-types';
import { computed, inject, onScopeDispose, provide, ref, shallowReactive, watch, type InjectionKey, type Ref } from 'vue';
import * as edit from '../automations/content.ts';
import type { AutomationEditor } from '../automations/editor.ts';
import { byPlace, itemOf } from '../automations/problems.ts';
import { useRuleText } from './rule-text.ts';

/** What the parts of the visual editor share. Every place is a pointer into the content. */
export interface RuleEditor {
  readonly content: unknown;
  readonly locked: boolean;
  /** The critical controls it moves away from their safe value, as last checked. */
  readonly critical: readonly string[];
  readonly problems: AutomationEditor['problems'];
  /** The id of the automation, which cannot name itself. */
  readonly self: string | undefined;
  /** The item whose fields are shown: one at a time. */
  open: string | undefined;
  toggle: (path: string) => void;
  /** Undefined takes the key away. */
  set: (path: string, value: unknown) => void;
  /** A change that moves things around without anything to open. */
  replace: (content: unknown) => void;
  add: (list: string, item: unknown) => void;
  remove: (path: string) => void;
  duplicate: (path: string) => void;
  move: (path: string, by: -1 | 1) => void;
  canMove: (path: string, by: -1 | 1) => boolean;
}

const RULE_EDITOR: InjectionKey<RuleEditor> = Symbol('rule editor');
const PLACES: InjectionKey<{ shown: Map<string, number>; at: (place: string) => readonly Problem[] }> = Symbol('places');

export interface RuleEditorOptions {
  editor: AutomationEditor;
  /** Called with where an item went, for the eye and the keyboard to follow it. */
  onMove: (path: string, by: -1 | 1 | undefined) => void;
}

export function provideRuleEditor({ editor, onMove }: RuleEditorOptions): { open: Ref<string | undefined>; reveal: (path: string) => string | undefined } {
  const open = ref<string>();

  function change(next: unknown, at: string | undefined, by?: -1 | 1): void {
    if (editor.busy) return;
    const before = open.value;
    editor.setContent(next, true);
    open.value = at;
    if (at !== undefined && at !== before) onMove(at, by);
  }

  const rules: RuleEditor = {
    get content() {
      return editor.content;
    },
    get locked() {
      return editor.busy;
    },
    get critical() {
      return editor.drives.filter(({ critical, leavesSafe }) => critical && leavesSafe).map(({ device, capability }) => `${device}.${capability}`);
    },
    get problems() {
      return editor.problems;
    },
    get self() {
      return editor.base?.id;
    },
    get open() {
      return open.value;
    },
    set open(path) {
      open.value = path;
    },
    toggle: (path) => (open.value = open.value === path ? undefined : path),
    set: (path, value) => {
      if (!editor.busy) editor.setContent(edit.write(editor.content, path, value));
    },
    replace: (content) => change(content, open.value),
    add: (list, item) => {
      const before = edit.read(editor.content, list);
      const index = Array.isArray(before) ? before.length : 0;
      change(edit.insert(editor.content, list, index, item), `${list}/${index}`);
    },
    remove: (path) => change(edit.remove(editor.content, path), undefined),
    duplicate: (path) => {
      const { list, index } = edit.split(path);
      change(edit.duplicate(editor.content, path), `${list}/${index + 1}`);
    },
    move: (path, by) => {
      const moved = edit.move(editor.content, path, by);
      if (moved) change(moved.content, moved.path, by);
    },
    canMove: (path, by) => edit.move(editor.content, path, by) !== undefined,
  };
  provide(RULE_EDITOR, rules);

  /** What is on screen, counted: a problem goes to the closest place of these. */
  const shown = shallowReactive(new Map<string, number>());
  const places = computed(() => byPlace(editor.problems, (place) => shown.has(place)));
  provide(PLACES, { shown, at: (place) => places.value.get(place) ?? [] });

  return {
    open,
    /** Opens what hides a place, and says which item it is. */
    reveal: (path) => (open.value = itemOf(path) ?? open.value),
  };
}

export function useRuleEditor(): RuleEditor {
  const rules = inject(RULE_EDITOR);
  if (!rules) throw new Error('Outside of the visual editor');
  return rules;
}

/** What is wrong at a place, or further inside where nothing on screen is closer. */
export function useProblemsAt(path: () => string) {
  const places = inject(PLACES);
  const rules = useRuleEditor();
  const say = useRuleText();
  if (!places) throw new Error('Outside of the visual editor');
  const { shown, at } = places;

  function leave(place: string): void {
    const count = (shown.get(place) ?? 1) - 1;
    if (count > 0) shown.set(place, count);
    else shown.delete(place);
  }
  watch(
    path,
    (place, before) => {
      if (before !== undefined) leave(before);
      shown.set(place, (shown.get(place) ?? 0) + 1);
    },
    { immediate: true },
  );
  onScopeDispose(() => leave(path()));

  return computed(() =>
    at(path()).map((problem) => ({ severity: problem.severity, ...say.problem(problem, edit.read(rules.content, problem.path)) })),
  );
}
