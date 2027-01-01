import type { AutomationCheck, AutomationDetails, Problem } from '@nexumplus/core/api-types';
import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue';
import { ApiError } from '../api/client.ts';
import { useAutomationsStore } from '../stores/automations.ts';
import { useSessionStore } from '../stores/session.ts';
import { isFields, isLinked } from './content.ts';
import { hasErrors } from './problems.ts';

/** Without a key pressed for that long, what was written is worth checking. */
const PAUSE_MS = 500;

export type EditorMode = 'visual' | 'text';

export interface EditorStart {
  /** The one being changed. Absent for one that does not exist yet. */
  automation?: AutomationDetails | undefined;
  name?: string;
  text: string;
  /** Undefined when the text could not be read. */
  content: unknown;
  /** Made here to start from: not worth checking until someone writes. */
  blank?: boolean;
  /** What a new one is given besides its content. */
  settings?: Pick<AutomationDetails, 'icon' | 'enabled' | 'starters'>;
}

export type AutomationEditor = ReturnType<typeof useAutomationEditor>;

/**
 * One automation being written, as a text and as data. Either may be ahead of the other: the server, which keeps
 * the comments of what did not change, turns one into the other as it checks. The text is what is saved.
 */
export function useAutomationEditor(start: EditorStart) {
  const { api } = useSessionStore();
  const automations = useAutomationsStore();

  /** As last saved, by whoever. Undefined for a new one. */
  const base = shallowRef<AutomationDetails | undefined>(start.automation);
  const savedText = ref(start.automation ? (start.automation.text ?? '') : '');
  const name = ref(start.name ?? '');
  const settings = shallowRef(start.settings);

  const text = ref(start.text);
  const content = shallowRef<unknown>(start.content);
  const mode = ref<EditorMode>(isVisual(start.content) ? 'visual' : 'text');
  const isBlank = start.blank === true;
  const ahead = ref<EditorMode | undefined>(isBlank ? mode.value : undefined);
  /** Of whoever is here: the server says of the automation itself what its owner may do. */
  const problems = shallowRef<readonly Problem[]>([]);

  /** Everything it may write to, as last checked. */
  const drives = shallowRef<AutomationCheck['drives']>([]);

  const theirs = shallowRef<AutomationDetails>();
  const error = shallowRef<ApiError>();
  const busy = ref(false);
  /** Goes up when the first problem has to be brought into view. */
  const pointed = ref(0);

  /** As the server tells them apart. */
  const isScript = computed(() => (ahead.value === 'text' || content.value === undefined ? /^script:/m.test(text.value) : isFields(content.value) && 'script' in content.value));
  const isNew = computed(() => base.value === undefined);
  const isTouched = ref(false);
  const isChanged = computed(() => {
    // A new one that nobody touched is nothing to lose.
    if (isNew.value) return isTouched.value || name.value !== (start.name ?? '');
    return ahead.value === 'visual' || text.value !== savedText.value;
  });

  // --- Checking

  let version = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Nothing checked it since it changed. */
  const isUnchecked = ref(true);

  function touch(by: EditorMode, delay = PAUSE_MS): void {
    version += 1;
    ahead.value = by;
    isUnchecked.value = isTouched.value = true;
    error.value = undefined;
    clearTimeout(timer);
    timer = setTimeout(() => void settle().catch(ignore), delay);
  }

  function setText(next: string): void {
    if (next === text.value) return;
    text.value = next;
    touch('text');
  }

  /** `moved`: the places of the problems may no longer be right. */
  function setContent(next: unknown, moved = false): void {
    content.value = next;
    if (moved) problems.value = [];
    touch('visual', moved ? 50 : PAUSE_MS);
  }

  async function check(): Promise<void> {
    const asked = version;
    const automation = base.value && { automation: base.value.id };
    const body = ahead.value === 'visual' ? { ...automation, base: text.value, content: content.value as Record<string, unknown> } : { ...automation, text: text.value };
    const result = await api.automations.check(body);
    if (asked !== version) return;
    problems.value = result.problems;
    drives.value = result.drives;
    isUnchecked.value = false;
    if (ahead.value === 'visual') {
      // Without a text, it cannot be written yet: the data stays ahead.
      if (result.text === null) return;
      text.value = result.text;
    } else content.value = result.content ?? undefined;
    ahead.value = undefined;
  }

  /** Waits until what is on screen was checked. */
  async function settle(): Promise<void> {
    clearTimeout(timer);
    // Once more if it changed meanwhile.
    while (isUnchecked.value) await check();
  }

  function ignore(caught: unknown): void {
    if (!(caught instanceof ApiError)) throw caught;
    // Deleted meanwhile: told by `isGone`. The connection is lost: saving will tell.
  }

  // --- Going from one to the other

  /** Known once it was checked: nothing is taken for right before. */
  const canShow = computed(() => ({
    visual: isUnchecked.value ? isVisual(content.value) || ahead.value === 'text' : isVisual(content.value),
    text: isUnchecked.value || ahead.value !== 'visual',
  }));

  async function show(next: EditorMode): Promise<void> {
    if (next === mode.value) return;
    if (isNew.value && isBlank && !isTouched.value) {
      ahead.value = mode.value = next;
      return;
    }
    try {
      await settle();
      if (canShow.value[next]) mode.value = next;
      else pointed.value += 1;
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught;
      error.value = caught;
    }
  }

  // --- Others

  const isGone = computed(() => base.value !== undefined && automations.list !== undefined && automations.infoOf(base.value.id) === undefined);

  function restart(automation: AutomationDetails): void {
    version += 1;
    clearTimeout(timer);
    base.value = automation;
    theirs.value = error.value = ahead.value = undefined;
    isUnchecked.value = false;
    savedText.value = text.value = automation.text ?? '';
    content.value = automation.content ?? undefined;
    problems.value = automation.problems ?? [];
    if (!isVisual(content.value)) mode.value = 'text';
  }

  /** The same words saved again only change whose they are. */
  async function compare(): Promise<void> {
    const before = base.value;
    if (!before) return;
    const now = await api.automations.read(before.id);
    if (base.value !== before || now.revision === before.revision) return;
    if (!isChanged.value) recheck(now);
    else if (now.text === savedText.value) {
      base.value = now;
      theirs.value = undefined;
    } else theirs.value = now;
  }
  watch(
    () => base.value && automations.infoOf(base.value.id)?.revision,
    (revision) => {
      if (busy.value || revision === undefined || revision === base.value?.revision) return;
      void compare().catch(ignore);
    },
  );
  onScopeDispose(() => {
    version += 1;
    isUnchecked.value = false;
    clearTimeout(timer);
  });
  if (!isBlank) void settle().catch(ignore);

  /** Goes on with this one, which will replace what the other did. */
  function keepMine(): void {
    if (!theirs.value) return;
    base.value = theirs.value;
    savedText.value = theirs.value.text ?? '';
    theirs.value = undefined;
  }
  function takeTheirs(): void {
    if (theirs.value) recheck(theirs.value);
  }
  function recheck(automation: AutomationDetails): void {
    restart(automation);
    isUnchecked.value = true;
    void settle().catch(ignore);
  }

  // --- Saving

  async function send(): Promise<AutomationDetails> {
    // One that was deleted is made again, rather than losing what was written.
    if (isGone.value || !base.value) {
      const { icon = null, enabled = true, starters = null } = settings.value ?? base.value ?? {};
      return api.automations.create({ name: (base.value?.name ?? name.value).trim(), icon, enabled, starters, text: text.value });
    }
    return api.automations.setContent(base.value.id, { revision: base.value.revision, text: text.value });
  }

  /** What was saved, or undefined when it was not: `problems`, `theirs` or `error` then say why. */
  async function save(): Promise<AutomationDetails | undefined> {
    if (busy.value || theirs.value) return undefined;
    busy.value = true;
    error.value = undefined;
    try {
      await settle();
      if (hasErrors(problems.value)) {
        pointed.value += 1;
        return undefined;
      }
      const saved = await sendOver();
      if (!saved) return undefined;
      automations.accept(saved);
      restart(saved);
      return saved;
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught;
      if (caught.code === 'invalid_automation' && caught.problems.length > 0) {
        problems.value = caught.problems;
        pointed.value += 1;
      } else error.value = caught;
      return undefined;
    } finally {
      busy.value = false;
    }
  }

  async function sendOver(): Promise<AutomationDetails | undefined> {
    try {
      return await send();
    } catch (caught) {
      if (!(caught instanceof ApiError) || caught.code !== 'content_changed') throw caught;
      await compare();
      return theirs.value ? undefined : send();
    }
  }

  return reactive({
    base,
    name,
    text,
    content,
    mode,
    ahead,
    problems,
    drives,
    pointed,
    theirs,
    error,
    busy,
    isNew,
    isScript,
    isChanged,
    isGone,
    isUnchecked,
    canShow,
    setText,
    setContent,
    settle,
    show,
    keepMine,
    takeTheirs,
    save,
  });
}

/** Whether the visual editor has something to draw: a script has its text only. */
export const isVisual = (content: unknown): boolean => isFields(content) && (Array.isArray(content.actions) || isLinked(content));
