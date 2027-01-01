import type { Entry, Permission, Scalar, StoreIntegration } from '@nexumplus/core/api-types';
import { getActivePinia } from 'pinia';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, type App, type Component } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { VApp } from 'vuetify/components';
import { ApiError } from '../src/api/client.ts';
import { applyLanguage, i18n } from '../src/plugins/i18n.ts';
import { installVuetify } from '../src/plugins/vuetify.ts';
import IntegrationsView from '../src/views/IntegrationsView.vue';
import ShellView from '../src/views/ShellView.vue';
import { FakeSocket } from './fake-socket.ts';
import { flushPromises } from './flush.ts';
import { fakeIntegration, fakePreview, fakeStore, installFakes, removeFakes, signIn } from './live-setup.ts';

let app: App | undefined;
beforeAll(() => applyLanguage('en'));
beforeEach(installFakes);
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  removeFakes();
});

const ALL: Permission[] = ['devices.view', 'integrations.manage', 'integrations.install'];
const PAGES = ['home', 'devices', 'automations', 'settings', 'integrations', 'system', 'users', 'account'];

interface Options {
  integrations?: StoreIntegration[];
  entries?: Entry[];
  permissions?: Permission[];
  state?: Record<string, Scalar>;
  view?: Component;
}

async function mount({ integrations = [], entries = [], permissions = ALL, state = {}, view = IntegrationsView }: Options) {
  vi.setSystemTime('2026-01-01T00:00:00.000Z');
  vi.stubGlobal('visualViewport', new EventTarget());
  const session = signIn(...permissions);
  const { store } = session.api;
  vi.spyOn(session.api.integrations, 'list').mockResolvedValue([]);
  vi.spyOn(session.api.entries, 'list').mockResolvedValue(entries);
  vi.spyOn(session.api.discovery, 'list').mockResolvedValue({ scanning: false, items: [] });
  vi.spyOn(session.api.devices, 'list').mockResolvedValue([]);
  const calls = {
    read: vi.spyOn(store, 'read').mockResolvedValue(fakeStore(integrations)),
    preview: vi.spyOn(store, 'preview').mockResolvedValue(fakePreview()),
    confirm: vi.spyOn(store, 'confirm').mockResolvedValue(fakeIntegration('wave')),
    forget: vi.spyOn(store, 'forget').mockResolvedValue(undefined),
    remove: vi.spyOn(store, 'remove').mockResolvedValue(fakeStore()),
    goBack: vi.spyOn(store, 'goBack').mockResolvedValue(fakeIntegration('wave')),
    check: vi.spyOn(store, 'check').mockResolvedValue(fakeStore(integrations)),
    updateSettings: vi.spyOn(store, 'updateSettings').mockResolvedValue(fakeStore(integrations)),
  };
  const options = document.body.appendChild(document.createElement('div'));
  if (view === IntegrationsView) options.id = 'page-options';
  const root = document.body.appendChild(document.createElement('div'));
  const router = createRouter({
    history: createMemoryHistory(),
    routes: PAGES.map((name) => ({ path: name === 'home' ? '/' : `/${name}`, name, component: { render: () => null }, meta: { access: 'signed-in' as const } })),
  });
  app = createApp({ render: () => h(VApp, () => h(view)) });
  app.use(getActivePinia()!).use(i18n);
  installVuetify(app);
  app.use(router).mount(root);
  const socket = FakeSocket.last;
  socket.open();
  const time = '2026-01-01T00:00:00.000Z';
  const defaults = { updates: 0, revision: 'a', checking: false, checkedAt: time, automaticCheck: true, rateLimitedUntil: null, 'index.state': 'ok', 'index.readAt': time };
  socket.receive({ type: 'snapshot', topic: 'store', state: { ...defaults, ...state } });
  await flushPromises();

  const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
  const button = (text: string) => all('button').filter((found) => found.textContent.trim() === text);
  const press = async (element: HTMLElement | undefined) => {
    element!.click();
    await vi.advanceTimersByTimeAsync(300);
  };
  const menu = (label: string) => all('button').find((found) => found.getAttribute('aria-label') === label);
  const choose = (text: string) => press(all('.v-list-item').find((found) => found.textContent.trim() === text));
  const dialog = () => all('.v-dialog').at(-1);
  const patch = async (changes: Record<string, Scalar>) => {
    socket.receive({ type: 'patch', topic: 'store', changes, removed: [] });
    await flushPromises();
  };
  return { ...calls, root, options, button, press, menu, choose, dialog, patch };
}

describe('the page of integrations', () => {
  it('shows without any action of the store what someone may see but not install', async () => {
    const integrations = [
      fakeIntegration('wave', { updateAvailable: true, availableVersion: '2.0.0', previousVersion: '0.9.0' }),
      fakeIntegration('by_address', { source: 'address', broken: { code: 'files_missing', message: '' } }),
      fakeIntegration('other', { version: null }),
    ];
    const { root, options, button, menu } = await mount({ integrations, permissions: ['devices.view', 'integrations.manage'] });
    expect(root.textContent).toContain('Update available: 2.0.0');
    expect(root.textContent).toContain('Not in the list');
    expect(root.textContent).toContain('Files missing');
    expect(root.textContent).toContain('Available');
    expect(options.querySelector('button')).toBeNull();
    expect(menu('Actions for wave')).toBeUndefined();
    expect([...button('Update'), ...button('Install'), ...button('Repair'), ...button('Try again')]).toEqual([]);
    expect(button('Enable')).toHaveLength(1);
  });

  it('leads to where a bug is reported, when that is known', async () => {
    const official = 'https://github.com/rubtatex/nexum-plus/issues';
    const integrations = [
      fakeIntegration('wave'),
      fakeIntegration('other', { version: null }),
      fakeIntegration('virtual', { source: 'official', repository: null, issuesUrl: official }),
      fakeIntegration('by_hand', { source: 'address', issuesUrl: null }),
    ];
    const { root } = await mount({ integrations, permissions: ['devices.view', 'integrations.manage'] });
    const links = [...root.querySelectorAll('a')].filter((link) => link.textContent.trim() === 'Report a bug');
    expect(links.map((link) => [link.getAttribute('aria-label'), link.getAttribute('href')])).toEqual([
      ['Report a bug: wave', 'https://github.com/someone/wave/issues'],
      ['Report a bug: virtual', official],
      ['Report a bug: other', 'https://github.com/someone/other/issues'],
    ]);
    for (const link of links) expect([link.target, link.rel]).toEqual(['_blank', 'noopener noreferrer']);
  });

  it('installs what was shown, once confirmed', async () => {
    const other = fakeIntegration('wave', { version: null });
    const { button, press, dialog, preview, confirm, read } = await mount({ integrations: [other] });
    await press(button('Install')[0]);
    expect(preview).toHaveBeenCalledExactlyOnceWith({ id: 'wave' });
    expect(confirm).not.toHaveBeenCalled();
    for (const text of ['Install Wave?', '2.0.0', 'someone/wave', 'Community', '2 KiB', 'Gauge', 'Its code runs with all the rights of the server.']) {
      expect(dialog()!.textContent).toContain(text);
    }
    read.mockClear();
    await press(button('Install').at(-1));
    expect(confirm).toHaveBeenCalledExactlyOnceWith('p1', { sha256: 'b'.repeat(64) });
    expect(read).toHaveBeenCalled();
  });

  it('shows the words of the author as text, and warns about what is unusual', async () => {
    const { button, press, dialog, preview } = await mount({ integrations: [fakeIntegration('wave', { updateAvailable: true })] });
    preview.mockResolvedValue(
      fakePreview({
        action: 'update',
        installedVersion: '1.0.0',
        enabled: true,
        listed: false,
        listedRepository: 'real/wave',
        formerRepository: 'old/wave',
        release: { tag: 'v2.0.0', publishedAt: null, notes: `<img src=x onerror=alert(1)> **bold**\n${'line\n'.repeat(20)}` },
      }),
    );
    await press(button('Update')[0]);
    const text = dialog()!.textContent;
    expect(text).toContain('<img src=x onerror=alert(1)> **bold**');
    expect(dialog()!.querySelector('img')).toBeNull();
    expect(dialog()!.querySelector('details')!.open).toBe(false);
    for (const warning of ['real/wave', 'old/wave', 'Its devices stop during the change of version.']) expect(text).toContain(warning);
  });

  it('follows the download, and throws away what arrives after leaving', async () => {
    const { button, press, dialog, preview, forget, patch } = await mount({ integrations: [fakeIntegration('wave', { version: null })] });
    let answer: () => void = () => {};
    preview.mockReturnValue(new Promise((resolve) => (answer = () => resolve(fakePreview()))));
    await press(button('Install')[0]);
    await patch({ 'download.received': 1024, 'download.total': 4096 });
    expect(dialog()!.textContent).toContain('1 KiB of 4 KiB');
    await press(button('Cancel')[0]);
    answer();
    await flushPromises();
    expect(forget).toHaveBeenCalledExactlyOnceWith('p1');
  });

  it('asks for another preview when the first has expired', async () => {
    const { button, press, dialog, preview } = await mount({ integrations: [fakeIntegration('wave', { version: null })] });
    await press(button('Install')[0]);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(dialog()!.textContent).toContain('Preview expired.');
    await press(button('Try again')[0]);
    expect(preview).toHaveBeenCalledTimes(2);
  });

  it('takes an address, and says on the field what is wrong with it', async () => {
    const { menu, press, choose, dialog, preview, button } = await mount({});
    await press(menu('Actions for integrations'));
    await choose('Add by address');
    const field = dialog()!.querySelector('input')!;
    field.value = ' someone/wave ';
    field.dispatchEvent(new Event('input'));
    await flushPromises();
    preview.mockRejectedValueOnce(new ApiError(404, 'unknown_repository', ''));
    await press(button('Continue')[0]);
    expect(preview).toHaveBeenCalledWith({ repository: 'someone/wave' });
    expect(dialog()!.querySelector('.v-messages')!.textContent).toContain('Repository not found, or private.');
    await press(button('Continue')[0]);
    expect(dialog()!.textContent).toContain('Install Wave?');
  });

  it('keeps the devices of what is removed, unless asked otherwise', async () => {
    const { menu, press, choose, dialog, button, remove } = await mount({ integrations: [fakeIntegration('wave', { entries: 1 })] });
    await press(menu('Actions for wave'));
    await choose('Remove');
    expect(dialog()!.textContent).not.toContain('This cannot be undone.');
    await press(button('Remove').at(-1));
    expect(remove).toHaveBeenLastCalledWith('wave', 'keep');
  });

  it('forgets them when asked', async () => {
    const { menu, press, choose, dialog, button, remove } = await mount({ integrations: [fakeIntegration('wave', { entries: 1 })] });
    await press(menu('Actions for wave'));
    await choose('Remove');
    await press(dialog()!.querySelector<HTMLElement>('input[type="checkbox"]')!);
    expect(dialog()!.textContent).toContain('This cannot be undone.');
    await press(button('Remove').at(-1));
    expect(remove).toHaveBeenLastCalledWith('wave', 'forget');
  });

  it('says what became of what was configured with an integration that is gone or broken', async () => {
    const entry = (id: string): Entry => ({ id, integration: id, title: `Box ${id}`, status: 'failed', error: 'This integration is not installed', errorCode: null, devices: [], createdAt: '2026-01-01T00:00:00.000Z' });
    const integrations = [
      fakeIntegration('gone', { version: null, entries: 1 }),
      fakeIntegration('wave', { entries: 1, broken: { code: 'files_missing', message: '' } }),
    ];
    const { root, menu } = await mount({ integrations, entries: [entry('gone'), entry('wave')] });
    const row = (title: string) => [...root.querySelectorAll('.row-card')].find((found) => found.textContent.includes(title))!.textContent;
    expect(row('Box gone')).toContain('Integration not installed');
    expect(row('Box gone')).not.toContain('Failed');
    expect(menu('Reload Box gone')).toBeUndefined();
    expect(menu('Remove Box gone')).toBeDefined();
    expect(row('Box wave')).toContain('Files missing');
    expect(root.textContent).not.toContain('This integration is not installed');
  });

  it('goes back to the version that was kept, once confirmed', async () => {
    const { menu, press, choose, button, goBack } = await mount({ integrations: [fakeIntegration('wave', { previousVersion: '0.9.0' })] });
    await press(menu('Actions for wave'));
    await choose('Go back to version 0.9.0');
    expect(goBack).not.toHaveBeenCalled();
    await press(button('Go back').at(-1));
    expect(goBack).toHaveBeenCalledExactlyOnceWith('wave', { version: '0.9.0' });
  });

  it('says why nothing new is known, and until when to wait', async () => {
    const { root, button, press, check, patch } = await mount({ state: { 'index.state': 'unreachable' } });
    expect(root.textContent).toContain('List unreachable, read on');
    await press(button('Try again')[0]);
    expect(check).toHaveBeenCalledOnce();
    await patch({ 'index.state': 'ok', rateLimitedUntil: '2026-01-01T00:00:10.000Z' });
    expect(root.textContent).toContain('GitHub asks to wait until');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(root.textContent).toContain('Checked on');
    await patch({ checking: true });
    expect(root.textContent).toContain('Checking…');
  });

  it('checks and changes the daily check from the menu of the page', async () => {
    const { menu, press, choose, check, updateSettings } = await mount({});
    await press(menu('Actions for integrations'));
    await choose('Check for updates');
    expect(check).toHaveBeenCalledOnce();
    await press(menu('Actions for integrations'));
    await choose('Daily check');
    expect(updateSettings).toHaveBeenCalledExactlyOnceWith({ automaticCheck: false });
  });

  it('shows what is under way and what was given up', async () => {
    const integrations = [
      fakeIntegration('wave', { operation: 'updating' }),
      fakeIntegration('other', { failure: { version: '2.0.0', message: 'Oops' }, checkError: 'no_release' }),
    ];
    const { root, menu } = await mount({ integrations });
    expect(root.textContent).toContain('Updating…');
    expect((menu('Actions for wave') as HTMLButtonElement).disabled).toBe(true);
    expect(root.textContent).toContain('Version 2.0.0 given up: Oops');
    expect(root.textContent).toContain('Not checked for updates. This repository has not released any version.');
  });
});

describe('the navigation', () => {
  it('counts the updates next to the settings', async () => {
    const { root, read } = await mount({ view: ShellView, state: { updates: 2 } });
    const entry = [...root.querySelectorAll('nav a, nav button')].filter((found) => found.textContent.includes('2 updates available'));
    expect(entry).toHaveLength(1);
    expect(read).not.toHaveBeenCalled();
  });
});
