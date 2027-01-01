import type { AutomationCheck, BlueprintChanges, BlueprintDetails, BlueprintInput, BlueprintPreview, Capability } from '@nexumplus/core/api-types';
import { getActivePinia } from 'pinia';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, ref, type App, type Component } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { useAutomationEditor, type EditorStart } from '../src/automations/editor.ts';
import { around, diffLines } from '../src/blueprints/diff.ts';
import { readTextFile } from '../src/blueprints/files.ts';
import RulesEditor from '../src/components/automation/RulesEditor.vue';
import BlueprintChangesDialog from '../src/components/blueprints/BlueprintChangesDialog.vue';
import BlueprintImportDialog from '../src/components/blueprints/BlueprintImportDialog.vue';
import { applyLanguage, i18n } from '../src/plugins/i18n.ts';
import { installVuetify } from '../src/plugins/vuetify.ts';
import { useDevicesStore } from '../src/stores/devices.ts';
import { flushPromises } from './flush.ts';
import { fakeDevice, installFakes, removeFakes, signIn } from './live-setup.ts';

let app: App | undefined;
beforeAll(() => applyLanguage('en'));
beforeEach(() => {
  installFakes();
  // Dialogs need it, and happy-dom has none.
  vi.stubGlobal('visualViewport', new EventTarget());
});
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  removeFakes();
});

const EVIL = '<img src=x onerror=alert(1)>';
const input = (key: string, changes: Partial<BlueprintInput> = {}): BlueprintInput => ({ key, name: key, type: 'number', ...changes });
const HASH = 'a'.repeat(64);
const blueprint = (changes: Partial<BlueprintDetails> = {}): BlueprintDetails => ({
  id: 'waves',
  kind: 'automation',
  name: 'Waves',
  description: null,
  author: null,
  inputs: [],
  source: null,
  hash: HASH,
  revision: 'b1',
  valid: true,
  savedBy: { name: 'A', token: null },
  savedAt: '2026-01-01T00:00:00.000Z',
  automations: [],
  text: 'one\ntwo\n',
  problems: [],
  ...changes,
});

async function mount(component: Component, props: Record<string, unknown>) {
  const root = document.body.appendChild(document.createElement('div'));
  const page = { render: () => null };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: page },
      { path: '/blueprints/:id', name: 'blueprint', component: page },
    ],
  });
  app = createApp({ render: () => h(component, props) });
  app.use(getActivePinia()!).use(i18n);
  installVuetify(app);
  app.use(router).mount(root);
  await flushPromises();
  return router;
}
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((found) => found.textContent.trim() === text)!;
async function press(text: string): Promise<void> {
  button(text).click();
  await flushPromises();
}
async function type(field: Element | null, text: string): Promise<void> {
  (field as HTMLInputElement).value = text;
  field!.dispatchEvent(new Event('input', { bubbles: true }));
  await flushPromises();
}
/** A dialog, opened as a button does. */
async function open(component: Component, props: Record<string, unknown> = {}) {
  const isOpen = ref(false);
  const router = await mount({ render: () => h(component, { ...props, modelValue: isOpen.value, 'onUpdate:modelValue': (value: boolean) => (isOpen.value = value) }) }, {});
  isOpen.value = true;
  await flushPromises();
  return { router, isOpen };
}

describe('what changed in a text', () => {
  it('is told line by line', () => {
    expect(diffLines('a\nb\nc\nd', 'a\nx\nc\nd\ne')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'x' },
      { kind: 'same', text: 'c' },
      { kind: 'same', text: 'd' },
      { kind: 'added', text: 'e' },
    ]);
    expect(diffLines('a', 'a')).toEqual([{ kind: 'same', text: 'a' }]);
  });

  it('leaves out what is far from it', () => {
    const before = ['a', 'b', 'c', 'd', 'e'].join('\n');
    expect(around(diffLines(before, `${before}\nf`), 1).map((line) => line?.text)).toEqual([undefined, 'e', 'f']);
  });
});

describe('importing a blueprint', () => {
  const preview = (changes: Partial<BlueprintPreview> = {}): BlueprintPreview => ({
    text: `# ${EVIL}`,
    source: null,
    hash: HASH,
    valid: true,
    problems: [],
    blueprint: { kind: 'automation', name: EVIL, description: EVIL, author: EVIL, inputs: [input('level', { name: EVIL })] },
    ...changes,
  });

  it('shows what someone wrote as text only, and keeps it once confirmed', async () => {
    const { api } = signIn('devices.view', 'automations.manage');
    vi.spyOn(api.blueprints, 'preview').mockResolvedValue(preview());
    vi.spyOn(api.blueprints, 'list').mockResolvedValue([]);
    const create = vi.spyOn(api.blueprints, 'create').mockResolvedValue(blueprint());
    const { router, isOpen } = await open(BlueprintImportDialog);
    await press('Text');
    await type(document.querySelector('textarea'), 'x');
    await press('Continue');
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('pre')!.textContent).toBe(`# ${EVIL}`);
    expect(create).not.toHaveBeenCalled();
    await press('Import');
    expect(create).toHaveBeenCalledExactlyOnceWith(`# ${EVIL}`);
    expect(isOpen.value).toBe(false);
    expect(router.currentRoute.value.params.id).toBe('waves');
  });

  it('from an address keeps what was shown, and nothing else', async () => {
    const { api } = signIn('devices.view', 'automations.manage');
    const source = 'https://github.com/a/b/blob/main/c.yaml';
    const look = vi.spyOn(api.blueprints, 'preview').mockResolvedValue(preview({ source }));
    vi.spyOn(api.blueprints, 'list').mockResolvedValue([]);
    const keep = vi.spyOn(api.blueprints, 'import').mockResolvedValue(blueprint());
    await open(BlueprintImportDialog);
    await type(document.querySelector('input'), ` ${source} `);
    await press('Continue');
    expect(look).toHaveBeenCalledExactlyOnceWith({ address: source });
    await press('Import');
    expect(keep).toHaveBeenCalledExactlyOnceWith(source, HASH);
  });

  it('is not possible with an error', async () => {
    const { api } = signIn('devices.view', 'automations.manage');
    const problem = { severity: 'error', code: 'nested_blueprint', message: '', path: '/actions/0', line: 4, column: 1 } as const;
    vi.spyOn(api.blueprints, 'preview').mockResolvedValue(preview({ valid: false, problems: [problem] }));
    await open(BlueprintImportDialog);
    await press('Text');
    await type(document.querySelector('textarea'), 'x');
    await press('Continue');
    expect(document.body.textContent).toContain('Blueprint in a blueprint');
    expect(button('Import').disabled).toBe(true);
  });

  it('reads a file that is a text, and not too long', async () => {
    expect(await readTextFile(new Blob(['é']), 10)).toBe('é');
    await expect(readTextFile(new Blob([new Uint8Array([0xff, 0xfe, 0x00])]), 10)).rejects.toThrow('not_a_text');
    await expect(readTextFile(new Blob(['12345']), 4)).rejects.toThrow('text_too_long');
  });
});

describe('a new version of a blueprint', () => {
  const changes = (more: Partial<BlueprintChanges> = {}): BlueprintChanges => ({
    revision: 'b1',
    hash: 'b'.repeat(64),
    text: 'one\nthree\n',
    same: false,
    valid: true,
    problems: [],
    blueprint: { kind: 'automation', name: 'Waves', description: null, author: null, inputs: [input('speed', { name: 'Speed' })] },
    inputs: { added: ['speed'], removed: [], changed: [] },
    automations: [{ id: 'one', name: 'Evening', running: true, changesOwner: true, valid: false, problems: [{ severity: 'error', code: 'missing_input', message: '', path: '/with/speed', line: 2, column: 1 }] }],
    ...more,
  });

  it('is only taken once its effects were shown', async () => {
    const { api } = signIn('devices.view', 'automations.manage');
    vi.spyOn(api.blueprints, 'list').mockResolvedValue([]);
    const compare = vi.spyOn(api.blueprints, 'compare').mockResolvedValue(changes());
    const update = vi.spyOn(api.blueprints, 'update').mockResolvedValue(blueprint());
    await open(BlueprintChangesDialog, { blueprint: blueprint({ source: 'https://github.com/a/b/blob/main/c.yaml' }) });
    expect(compare).toHaveBeenCalledExactlyOnceWith('waves', undefined);
    const shown = document.body.textContent;
    for (const text of ['- two', '+ three', 'Inputs added', 'Speed', 'Evening', 'Once saved: your rights', 'Running: saving stops it', 'Will not start: has errors', 'Speed \u00B7 Missing']) expect(shown).toContain(text);
    expect(update).not.toHaveBeenCalled();
    await press('Update');
    expect(update).toHaveBeenCalledExactlyOnceWith('waves', { revision: 'b1', hash: 'b'.repeat(64) });
  });

  it('says when there is none', async () => {
    const { api } = signIn('devices.view', 'automations.manage');
    vi.spyOn(api.blueprints, 'compare').mockResolvedValue(changes({ same: true }));
    await open(BlueprintChangesDialog, { blueprint: blueprint() });
    expect(document.body.textContent).toContain('No new version');
    expect(button('Update')).toBeUndefined();
  });
});

describe('an automation that uses blueprints', () => {
  const LOCK: Capability = { key: 'lock', name: 'Lock', kind: 'toggle', role: 'other', sensitivity: 'critical', safeValue: false };
  const LEVEL: Capability = { key: 'level', name: 'Level', kind: 'level', role: 'other', sensitivity: 'low', safeValue: 0, min: 0, max: 100, step: 1 };

  async function edit(content: Record<string, unknown>, known: BlueprintDetails[], critical = false) {
    const { api } = signIn('devices.view', 'automations.manage');
    vi.spyOn(api.blueprints, 'list').mockResolvedValue(known);
    const drive = { device: 'box', capability: 'lock', critical: true, leavesSafe: true };
    const answer = (body: { content?: unknown }): AutomationCheck => ({
      valid: !critical,
      problems: critical ? [{ severity: 'error', code: 'critical_unattended', message: '', path: '', line: null, column: null }] : [],
      text: 'x',
      content: (body.content ?? content) as AutomationCheck['content'],
      drives: critical ? [drive] : [],
    });
    vi.spyOn(api.automations, 'check').mockImplementation((body) => Promise.resolve(answer(body)));
    const devices = useDevicesStore();
    vi.spyOn(devices, 'descriptions', 'get').mockReturnValue(new Map([['box', fakeDevice('box', { name: 'Box', capabilities: [LOCK, LEVEL] })]]));
    const start: EditorStart = { text: 'x', content };
    let editor!: ReturnType<typeof useAutomationEditor>;
    await mount(
      {
        setup() {
          editor = useAutomationEditor(start);
          return () => h(RulesEditor, { editor });
        },
      },
      {},
    );
    await vi.advanceTimersByTimeAsync(600);
    return editor;
  }

  it('shows what the blueprint asks for, and writes only that', async () => {
    const inputs = [input('waves', { name: 'Number of waves', default: 5 }), input('said', { name: 'Said', type: 'text' })];
    const editor = await edit({ blueprint: 'waves', with: { waves: 7 } }, [blueprint({ inputs, description: EVIL })]);
    expect(document.querySelector('img')).toBeNull();
    const field = document.querySelector<HTMLInputElement>('input[type="number"]')!;
    expect(field.value).toBe('7');
    await type(field, '9');
    expect(editor.content).toEqual({ blueprint: 'waves', with: { waves: 9 } });
  });

  it('has each critical control accepted by its name', async () => {
    const editor = await edit({ blueprint: 'waves', with: {} }, [blueprint()], true);
    const box = document.querySelector<HTMLInputElement>('fieldset input[type="checkbox"]')!;
    expect(document.querySelector('fieldset')!.textContent).toContain('Lock');
    expect(box.checked).toBe(false);
    box.click();
    await flushPromises();
    expect(editor.content).toEqual({ blueprint: 'waves', with: {}, allow_critical_unattended: ['box.lock'] });
  });

  it('takes back what accepted everything at once', async () => {
    const editor = await edit({ allow_critical_unattended: true, triggers: [{ time: '10:00' }], actions: [{ blueprint: 'waves', with: {} }] }, [blueprint({ kind: 'actions' })], true);
    expect(editor.content).not.toHaveProperty('allow_critical_unattended');
  });

  it('may have one button, whose text can be left out', async () => {
    const editor = await edit({ triggers: [{ button: 'Go' }], actions: [] }, []);
    document.querySelector<HTMLElement>('[data-path="/triggers/0"] .head')!.click();
    await flushPromises();
    const field = document.querySelector<HTMLInputElement>('input[maxlength="40"]')!;
    expect(field.value).toBe('Go');
    await type(field, '');
    expect(editor.content).toMatchObject({ triggers: [{ button: true }] });
  });
});
