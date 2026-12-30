import type { AutomationCheck, AutomationCheckRequest, AutomationDetails, Problem } from '@nexumplus/core/api-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import { ApiError } from '../src/api/client.ts';
import { useAutomationEditor, type EditorStart } from '../src/automations/editor.ts';
import { flushPromises } from './flush.ts';
import { fakeAutomation, installFakes, removeFakes, signIn } from './live-setup.ts';

beforeEach(installFakes);
afterEach(() => {
  vi.restoreAllMocks();
  removeFakes();
});

const error = (path: string): Problem => ({ severity: 'error', code: 'missing_key', message: '', path, line: 1, column: 1 });
const details = (changes: Partial<AutomationDetails> = {}) =>
  fakeAutomation('one', { text: '# mine\nactions: []\n', content: { actions: [] }, problems: [], ...changes });

/** Stands for the server: the text of a content is its JSON after the first line of what it is written into. */
const answer = ({ text, content, base }: AutomationCheckRequest): AutomationCheck => ({
  valid: true,
  problems: [],
  text: text ?? `${(base ?? '').split('\n')[0]}\n${JSON.stringify(content)}`,
  content: (content ?? { actions: [{ wait: '1s' }] }) as AutomationCheck['content'],
  drives: [],
});

function start(options: Partial<EditorStart> = {}) {
  const { api } = signIn('devices.view', 'automations.manage');
  const check = vi.spyOn(api.automations, 'check').mockImplementation((body) => Promise.resolve(answer(body)));
  const setContent = vi.spyOn(api.automations, 'setContent').mockImplementation((_id, { text }) => Promise.resolve(details({ text: text!, revision: 'r2' })));
  const create = vi.spyOn(api.automations, 'create').mockImplementation(({ text }) => Promise.resolve(details({ text: text! })));
  const read = vi.spyOn(api.automations, 'read').mockResolvedValue(details());
  const automation = details();
  const editor = effectScope().run(() => useAutomationEditor({ automation, text: automation.text!, content: automation.content, ...options }))!;
  return { editor, check, setContent, create, read };
}
const pause = () => vi.advanceTimersByTimeAsync(600);

describe('an automation being written', () => {
  it('is checked once whoever writes pauses, not at every key', async () => {
    const { editor, check } = start();
    await flushPromises();
    check.mockClear();
    for (const text of ['a', 'ab', 'abc']) editor.setText(text);
    expect(check).not.toHaveBeenCalled();
    await pause();
    expect(check).toHaveBeenCalledExactlyOnceWith({ automation: 'one', text: 'abc' });
    expect(editor.content).toEqual({ actions: [{ wait: '1s' }] });
  });

  it('takes the text the server makes of what was drawn, from the text that is not saved yet', async () => {
    const { editor, check, setContent } = start();
    editor.setText('# another comment\nactions: []\n');
    await editor.show('visual');
    editor.setContent({ actions: [{ finish: 'safe' }] });
    expect(editor.isChanged).toBe(true);
    await editor.show('text');
    expect(check).toHaveBeenLastCalledWith({ automation: 'one', content: { actions: [{ finish: 'safe' }] }, base: '# another comment\nactions: []\n' });
    expect(editor.text).toBe('# another comment\n{"actions":[{"finish":"safe"}]}');
    await editor.save();
    expect(setContent).toHaveBeenCalledWith('one', { revision: 'r1', text: editor.text });
    expect(editor.isChanged).toBe(false);
  });

  it('stays drawn while what is drawn cannot be written', async () => {
    const { editor, check } = start();
    check.mockImplementation((body) => Promise.resolve({ ...answer(body), valid: false, text: null, problems: [error('/actions/0')] }));
    editor.setContent({ actions: [{}] });
    await editor.show('text');
    expect(editor.mode).toBe('visual');
    expect(editor.canShow.text).toBe(false);
    expect(editor.content).toEqual({ actions: [{}] });
    expect(editor.isChanged).toBe(true);
  });

  it('forgets an answer about something older', async () => {
    const { editor, check } = start();
    await flushPromises();
    let release: (check: AutomationCheck) => void = () => undefined;
    check.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    editor.setText('old');
    await pause();
    editor.setText('new');
    release({ ...answer({ text: 'old' }), problems: [error('')] });
    await flushPromises();
    expect(editor.problems).toEqual([]);
    await pause();
    expect(editor.text).toBe('new');
  });

  it('is not sent with an error, which is pointed at', async () => {
    const { editor, check, setContent } = start();
    check.mockImplementation((body) => Promise.resolve({ ...answer(body), valid: false, problems: [error('/actions')] }));
    editor.setText('x');
    expect(await editor.save()).toBeUndefined();
    expect(setContent).not.toHaveBeenCalled();
    expect(editor.pointed).toBe(1);
    expect(editor.text).toBe('x');
  });

  it('survives a save by someone else', async () => {
    const { editor, setContent, read } = start();
    editor.setText('mine');
    setContent.mockRejectedValueOnce(new ApiError(409, 'content_changed', ''));
    read.mockResolvedValue(details({ revision: 'r9', text: 'theirs' }));
    expect(await editor.save()).toBeUndefined();
    expect(editor.text).toBe('mine');
    expect(editor.theirs?.revision).toBe('r9');
    editor.keepMine();
    expect(await editor.save()).toBeDefined();
    expect(setContent).toHaveBeenLastCalledWith('one', { revision: 'r9', text: 'mine' });
  });

  it('can be given up for the one of someone else', async () => {
    const { editor, setContent, read } = start();
    editor.setText('mine');
    setContent.mockRejectedValueOnce(new ApiError(409, 'content_changed', ''));
    read.mockResolvedValue(details({ revision: 'r9', text: 'theirs' }));
    await editor.save();
    editor.takeTheirs();
    expect(editor.text).toBe('theirs');
    expect(editor.isChanged).toBe(false);
  });

  it('is saved over the same words saved again', async () => {
    const { editor, setContent, read } = start();
    editor.setText('mine');
    setContent.mockRejectedValueOnce(new ApiError(409, 'content_changed', ''));
    read.mockResolvedValue(details({ revision: 'r9' }));
    expect(await editor.save()).toBeDefined();
    expect(setContent).toHaveBeenLastCalledWith('one', { revision: 'r9', text: 'mine' });
  });

  it('is not checked nor counted as changed before someone touches a new one', async () => {
    const { editor, check, create } = start({ automation: undefined, text: 'actions: []\n', blank: true });
    await pause();
    expect(check).not.toHaveBeenCalled();
    expect(editor.isChanged).toBe(false);
    editor.name = 'New';
    expect(editor.isChanged).toBe(true);
    await editor.save();
    expect(check).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: 'New', enabled: true, starters: null }));
  });
});
