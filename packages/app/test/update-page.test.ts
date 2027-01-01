import type { Blocker, Permission, ReturnPreview, Scalar, UpdateState } from '@nexumplus/core/api-types';
import { getActivePinia } from 'pinia';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, type App, type Component } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { VApp } from 'vuetify/components';
import { ApiError } from '../src/api/client.ts';
import UpdateCard from '../src/components/system/UpdateCard.vue';
import { applyLanguage, i18n } from '../src/plugins/i18n.ts';
import { installVuetify } from '../src/plugins/vuetify.ts';
import { useRestartStore } from '../src/stores/restart.ts';
import ShellView from '../src/views/ShellView.vue';
import { FakeSocket } from './fake-socket.ts';
import { flushPromises } from './flush.ts';
import { fakeAvailable, fakeOutcome, fakeStore, fakeUpdate, fakeUpdatePreview, installFakes, removeFakes, signIn, toUpdateState } from './live-setup.ts';

let app: App | undefined;
beforeAll(() => applyLanguage('en'));
beforeEach(installFakes);
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  removeFakes();
});

const ALL: Permission[] = ['devices.view', 'safety.stop', 'integrations.manage', 'system.view', 'system.update'];
const PAGES = ['home', 'devices', 'automations', 'settings', 'integrations', 'system', 'users', 'account'];

interface Options {
  update?: UpdateState;
  permissions?: Permission[];
  view?: Component;
}

const NOTHING_LOST: ReturnPreview = { version: '0.1.0', savedAt: '2026-01-01T00:00:00.000Z', lost: [], settingsChanged: false, history: 'kept', blockers: [] };

async function mount({ update = fakeUpdate(), permissions = ALL, view = UpdateCard }: Options) {
  vi.setSystemTime('2026-01-01T00:00:00.000Z');
  vi.stubGlobal('visualViewport', new EventTarget());
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
  const session = signIn(...permissions);
  vi.spyOn(session.api.devices, 'list').mockResolvedValue([]);
  vi.spyOn(session.api.automations, 'list').mockResolvedValue([]);
  vi.spyOn(session.api.store, 'read').mockResolvedValue(fakeStore());
  const calls = {
    read: vi.spyOn(session.api.update, 'read').mockResolvedValue(update),
    check: vi.spyOn(session.api.update, 'check').mockResolvedValue(update),
    updateSettings: vi.spyOn(session.api.update, 'updateSettings').mockResolvedValue(update),
    preview: vi.spyOn(session.api.update, 'preview').mockResolvedValue(fakeUpdatePreview()),
    confirm: vi.spyOn(session.api.update, 'confirm').mockResolvedValue(fakeUpdate({ step: 'restarting' })),
    forget: vi.spyOn(session.api.update, 'forget').mockResolvedValue(undefined),
    describeReturn: vi.spyOn(session.api.update, 'describeReturn').mockResolvedValue(NOTHING_LOST),
    goBack: vi.spyOn(session.api.update, 'goBack').mockResolvedValue(fakeUpdate({ step: 'restarting' })),
    noteOutcomeRead: vi.spyOn(session.api.update, 'noteOutcomeRead').mockResolvedValue({ ...update, outcome: null }),
  };
  const root = document.body.appendChild(document.createElement('div'));
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      ...PAGES.map((name) => ({ path: name === 'home' ? '/' : `/${name}`, name, component: { render: () => null }, meta: { access: 'signed-in' as const } })),
      ...['device', 'automation'].map((name) => ({ path: `/${name}/:id`, name, component: { render: () => null }, meta: { access: 'signed-in' as const } })),
    ],
  });
  app = createApp({ render: () => h(VApp, () => h(view, view === UpdateCard ? { nodeVersion: 'v26.0.0' } : {})) });
  app.use(getActivePinia()!).use(i18n);
  installVuetify(app);
  app.use(router).mount(root);
  const socket = FakeSocket.last;
  socket.open();
  const tell = async (topic: string, state: Record<string, Scalar>) => {
    socket.receive({ type: 'snapshot', topic, state });
    await flushPromises();
  };
  await tell('system/update', toUpdateState(update));

  const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
  const button = (text: string) => all('button').filter((found) => found.textContent.trim() === text);
  const press = async (element: HTMLElement | undefined) => {
    element!.click();
    await vi.advanceTimersByTimeAsync(300);
  };
  const menu = () => all('button').find((found) => found.getAttribute('aria-label') === 'Actions for the update');
  const choose = (text: string) => press(all('.v-list-item').find((found) => found.textContent.trim() === text));
  const dialog = () => all('.v-dialog').at(-1)!;
  return { ...calls, root, session, tell, all, button, press, menu, choose, dialog, restart: useRestartStore() };
}

const box = (...reasons: Blocker['reasons']): Blocker => ({ kind: 'device', id: 'box', name: 'Box', reasons });
const evening: Blocker = { kind: 'automation', id: 'evening', name: 'Evening', reasons: [] };

describe('the card of the update', () => {
  it('shows without any action what someone may see but not install', async () => {
    const update = fakeUpdate({ available: fakeAvailable(), previous: { version: '0.0.9', savedAt: '2026-01-01T00:00:00.000Z' }, outcome: fakeOutcome() });
    const { root, menu, all } = await mount({ update, permissions: ['system.view'] });
    for (const text of ['Installed version', '0.1.0', 'Version 0.2.0', '2 KiB', 'New.']) expect(root.textContent).toContain(text);
    expect(root.textContent).not.toContain('Version 0.2.0 installed.');
    expect(menu()).toBeUndefined();
    expect(all('button')).toEqual([]);
  });

  it('says that a server installed by hand cannot change itself, and still checks', async () => {
    const update = fakeUpdate({ installation: 'hand', available: fakeAvailable({ obstacle: 'installer_needed', next: null }) });
    const { root, button, menu, press, choose, check } = await mount({ update });
    expect(root.textContent).toContain('Installed by hand');
    expect(root.textContent).not.toContain('To be installed with the installer');
    expect(button('Install')).toEqual([]);
    await press(menu());
    await choose('Check');
    expect(check).toHaveBeenCalledOnce();
  });

  it.each([
    ['installer_needed', 'To be installed with the installer'],
    ['unsupported_architecture', 'Nothing for this machine'],
    ['incomplete_release', 'Release incomplete'],
  ] as const)('says why a version cannot be installed: %s', async (obstacle, text) => {
    const { root, button } = await mount({ update: fakeUpdate({ available: fakeAvailable({ obstacle, next: null }) }) });
    expect(root.textContent).toContain(text);
    expect(button('Install')).toEqual([]);
  });

  it('installs the version that has to come first', async () => {
    const { root, button, press, preview } = await mount({ update: fakeUpdate({ available: fakeAvailable({ version: '0.5.0', next: '0.2.0' }) }) });
    expect(root.textContent).toContain('Version 0.2.0 is installed first.');
    await press(button('Install version 0.2.0')[0]);
    expect(preview).toHaveBeenCalledExactlyOnceWith({ version: '0.2.0' });
  });

  it('says what kept the check from working, and waits when GitHub asks to', async () => {
    const checks = { automatic: true, running: false, checkedAt: null, rateLimitedUntil: null, error: 'github_unreachable' };
    const { root, tell } = await mount({ update: fakeUpdate({ checks }) });
    expect(root.textContent).toContain('GitHub is not answering.');
    await tell('system/update', toUpdateState(fakeUpdate({ checks: { ...checks, error: 'rate_limited', rateLimitedUntil: '2026-01-01T00:20:00.000Z' } })));
    expect(root.textContent).toContain('GitHub asks to wait until');
  });

  it('waits for the store, and for a change of version under way', async () => {
    const update = fakeUpdate({ available: fakeAvailable() });
    const { root, button, tell } = await mount({ update });
    await tell('store', { 'item.wave.operation': 'installing' });
    expect(root.textContent).toContain('An integration is being changed.');
    expect(button('Install')[0]!.hasAttribute('disabled')).toBe(true);
    await tell('store', { 'item.wave.operation': null });
    expect(button('Install')[0]!.hasAttribute('disabled')).toBe(false);
    await tell('system/update', toUpdateState({ ...update, step: 'downloading', download: { received: 1024, total: 4096 } }));
    expect(root.textContent).toContain('1 KiB of 4 KiB');
    expect(button('Install')[0]!.hasAttribute('disabled')).toBe(true);
  });
});

describe('installing', () => {
  const update = fakeUpdate({ available: fakeAvailable() });

  it('shows what it is as text, then restarts', async () => {
    const { button, press, dialog, preview, confirm, restart } = await mount({ update });
    preview.mockResolvedValue(fakeUpdatePreview({ notes: '<img src=x onerror=alert(1)>\n**bold**', nodeVersion: '27.0.0', convertsData: true }));
    await press(button('Install')[0]);
    const text = dialog().textContent;
    for (const part of ['Install version 0.2.0?', '0.1.0', '2 KiB', '27.0.0', 'Converted', 'The server restarts.', '<img src=x onerror=alert(1)>\n**bold**']) {
      expect(text).toContain(part);
    }
    expect(dialog().querySelector('img')).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    await press(button('Install').at(-1));
    expect(confirm).toHaveBeenCalledExactlyOnceWith('u1', { sha256: 'c'.repeat(64) });
    expect(restart.current).toEqual({ from: '0.1.0', to: '0.2.0' });
  });

  it('does not name a Node that stays the same', async () => {
    const { button, press, dialog } = await mount({ update });
    await press(button('Install')[0]);
    expect(dialog().textContent).not.toContain('Node.js');
  });

  it('lists what is in use, without forcing, until it has ended', async () => {
    const { button, press, dialog, preview, confirm, restart, tell } = await mount({ update });
    await tell('automations', { 'evening.revision': 'a', 'evening.name': 'Evening', 'evening.running': true });
    preview.mockResolvedValue(fakeUpdatePreview({ blockers: [evening, box('playing', 'recent_command')] }));
    await press(button('Install')[0]);
    for (const text of ['In use', 'Evening', 'running', 'Box', 'pattern playing, driven just now']) expect(dialog().textContent).toContain(text);
    expect([...dialog().querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual(['/automation/evening', '/device/box']);

    confirm.mockRejectedValueOnce(new ApiError(409, 'device_in_use', '', { blockers: [box('active')] }));
    await press(button('Try again')[0]);
    expect(restart.current).toBeUndefined();
    expect(dialog().textContent).not.toContain('Evening');
    expect(dialog().textContent).toContain('active');

    await tell('safety', { active: true, stoppedAt: null, stoppedByName: null, 'device.box': 'confirmed' });
    expect(dialog().textContent).not.toContain('In use');
    await press(button('Install').at(-1));
    expect(restart.current).toBeDefined();
  });

  it('keeps a lock left closed in the list after a general stop', async () => {
    const { button, press, dialog, preview, tell } = await mount({ update });
    await tell('safety', { active: true, stoppedAt: null, stoppedByName: null, 'device.box': 'confirmed', 'kept.box.lock': true });
    preview.mockResolvedValue(fakeUpdatePreview({ blockers: [box('kept_lock')] }));
    await press(button('Install')[0]);
    expect(dialog().textContent).toContain('left closed by the general stop');
  });

  it('forgets a last command once it is no longer recent', async () => {
    const { button, press, dialog, preview } = await mount({ update });
    preview.mockResolvedValue(fakeUpdatePreview({ blockers: [box('recent_command')] }));
    await press(button('Install')[0]);
    expect(dialog().textContent).toContain('driven just now');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(dialog().textContent).not.toContain('In use');
  });

  it('waits for the restart when the answer was lost with the server', async () => {
    const { button, press, confirm, restart, tell } = await mount({ update });
    await press(button('Install')[0]);
    confirm.mockRejectedValue(new ApiError(0, 'unreachable', ''));
    await press(button('Install').at(-1));
    expect(restart.current).toBeUndefined();
    await tell('system/update', toUpdateState({ ...update, step: 'restarting', target: '0.2.0' }));
    await press(button('Install').at(-1));
    expect(restart.current).toBeDefined();
  });

  it('says what is wrong, offers the version to install first, and expires', async () => {
    const { button, press, dialog, preview } = await mount({ update });
    preview.mockRejectedValueOnce(new ApiError(409, 'too_old', '', { version: '0.1.5' }));
    await press(button('Install')[0]);
    expect(dialog().textContent).toContain('Version 0.1.5 is installed first.');
    await press(button('Install version 0.1.5')[0]);
    expect(preview).toHaveBeenLastCalledWith({ version: '0.1.5' });
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(dialog().textContent).toContain('Preview expired.');
  });

  it('throws away what arrives after leaving', async () => {
    const { button, press, preview, forget } = await mount({ update });
    let answer: () => void = () => {};
    preview.mockReturnValue(new Promise((resolve) => (answer = () => resolve(fakeUpdatePreview()))));
    await press(button('Install')[0]);
    await press(button('Cancel')[0]);
    answer();
    await flushPromises();
    expect(forget).toHaveBeenCalledExactlyOnceWith('u1');
  });
});

describe('the outcome', () => {
  it.each([
    [fakeOutcome(), 'Version 0.2.0 installed.', false],
    [fakeOutcome({ kind: 'return', from: '0.2.0', to: '0.1.0', data: 'restored' }), 'Version 0.1.0 installed.', false],
    [fakeOutcome({ result: 'undone', reason: 'did_not_start', data: 'restored' }), 'Version 0.2.0 did not start. Version 0.1.0 is back. Data as it was before.', true],
    [fakeOutcome({ result: 'undone', reason: 'not_confirmed', data: 'lost' }), 'Version 0.2.0 did not answer in time. Version 0.1.0 is back. Backup not found: data left as it is.', true],
    [fakeOutcome({ result: 'undone', reason: 'not_applied', data: 'restored' }), 'The data of version 0.2.0 could not be put in place.', true],
    [fakeOutcome({ result: 'failed', reason: 'backup_failed' }), 'The data could not be backed up. Version 0.1.0 kept. Data unchanged.', true],
    [fakeOutcome({ result: 'failed', reason: 'stop_timeout' }), 'The server did not stop in time. Version 0.1.0 kept.', true],
    [fakeOutcome({ result: 'replaced', reason: 'files_missing' }), 'Files of version 0.2.0 are missing. Version 0.1.0 is back.', true],
    [fakeOutcome({ result: 'replaced', reason: 'files_missing', to: null }), 'The version in place is damaged. Version 0.1.0 is back.', true],
    [fakeOutcome({ result: 'undone', reason: 'something_new' }), 'Version 0.2.0 does not work.', true],
  ])('%# says it in words', async (outcome, text, isWarning) => {
    const { root, all } = await mount({ update: fakeUpdate({ outcome }) });
    expect(root.textContent).toContain(text);
    expect(all('.v-alert.text-warning')).toHaveLength(isWarning ? 1 : 0);
  });

  it('is a notice on any page, with what was said of it, until it is closed', async () => {
    const outcome = fakeOutcome({ result: 'failed', reason: 'backup_failed', message: 'EIO <b>' });
    const { root, button, press, noteOutcomeRead } = await mount({ update: fakeUpdate({ outcome }), view: ShellView });
    expect(root.textContent).toContain('The data could not be backed up.');
    expect(root.textContent).toContain('EIO <b>');
    await press(button('Close')[0]);
    expect(noteOutcomeRead).toHaveBeenCalledOnce();
    expect(root.textContent).not.toContain('The data could not be backed up.');
  });
});

describe('the return', () => {
  const update = fakeUpdate({ version: '0.2.0', previous: { version: '0.1.0', savedAt: '2026-01-01T00:00:00.000Z' } });

  it('is not offered without a version kept', async () => {
    const { menu, press, all } = await mount({});
    await press(menu());
    expect(all('.v-list-item').map((item) => item.textContent.trim())).toEqual(['Check', 'Daily check']);
  });

  it('says what is lost, then restarts', async () => {
    const { menu, press, choose, dialog, button, describeReturn, goBack, restart } = await mount({ update });
    describeReturn.mockResolvedValue({
      ...NOTHING_LOST,
      lost: [
        { kind: 'devices', counts: { added: 2, changed: 1, removed: 1 }, names: { added: ['A', 'B'], changed: ['C'], removed: ['D'] } },
        { kind: 'accounts', counts: { added: 1, changed: 0, removed: 1 }, names: null },
      ],
      settingsChanged: true,
      history: 'set_aside',
    });
    await press(menu());
    await choose('Go back to version 0.1.0');
    const text = dialog().textContent;
    for (const part of ['Go back to version 0.1.0?', 'Everything changed since', 'is lost.', '2 gone: A, B', '1 as before: C', '1 back: D', '1 gone', '1 valid again', 'As before', 'Set aside', 'sign in again.']) {
      expect(text).toContain(part);
    }
    expect(goBack).not.toHaveBeenCalled();
    expect(button('Go back')[0]!.className).toContain('bg-danger');
    await press(button('Go back')[0]);
    expect(goBack).toHaveBeenCalledExactlyOnceWith({ version: '0.1.0' });
    expect(restart.current).toEqual({ from: '0.2.0', to: '0.1.0' });
  });

  it('waits for what is in use, asking again by itself', async () => {
    const { menu, press, choose, dialog, button, describeReturn } = await mount({ update });
    describeReturn.mockResolvedValue({ ...NOTHING_LOST, blockers: [box('active')] });
    await press(menu());
    await choose('Go back to version 0.1.0');
    expect(dialog().textContent).toContain('In use');
    expect(button('Go back')[0]!.hasAttribute('disabled')).toBe(true);
    describeReturn.mockResolvedValue(NOTHING_LOST);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(button('Go back')[0]!.hasAttribute('disabled')).toBe(false);
    describeReturn.mockClear();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(describeReturn).not.toHaveBeenCalled();
  });
});

describe('the mark in the navigation', () => {
  const update = fakeUpdate({ available: fakeAvailable() });

  it('is there for who may update', async () => {
    const { all } = await mount({ update, view: ShellView });
    expect(all('.count').map((mark) => mark.textContent.trim())).toEqual(['11 update available']);
  });

  it('is not there for the others', async () => {
    const { all } = await mount({ update, view: ShellView, permissions: ['devices.view', 'system.view'] });
    expect(all('.count')).toEqual([]);
  });
});
