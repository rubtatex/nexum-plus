import type { Permission } from '@nexumplus/core/api-types';
import { getActivePinia } from 'pinia';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, type App, type Component } from 'vue';
import { viewDepthKey } from 'vue-router';
import { useDisplay } from 'vuetify';
import { VApp } from 'vuetify/components';
import { applyLanguage, i18n } from '../src/plugins/i18n.ts';
import { installVuetify } from '../src/plugins/vuetify.ts';
import { canOpen, followSession, router } from '../src/router/index.ts';
import SettingsView from '../src/views/settings/SettingsView.vue';
import ShellView from '../src/views/ShellView.vue';
import { FakeSocket } from './fake-socket.ts';
import { flushPromises } from './flush.ts';
import { fakeAvailable, fakeUpdate, installFakes, removeFakes, signIn, toUpdateState } from './live-setup.ts';

let app: App | undefined;
beforeAll(() => applyLanguage('en'));
beforeEach(installFakes);
afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  removeFakes();
});

const ALL: Permission[] = ['devices.view', 'history.view', 'integrations.manage', 'users.manage', 'system.view', 'system.update'];

/** With the routes of the application, but not its pages. */
async function mount(view: Component, permissions: Permission[], address = '/settings', width = 1280) {
  vi.stubGlobal('visualViewport', new EventTarget());
  const { api } = signIn(...permissions);
  vi.spyOn(api.devices, 'list').mockResolvedValue([]);
  vi.spyOn(api.automations, 'list').mockResolvedValue([]);
  await router.push(address);
  const root = document.body.appendChild(document.createElement('div'));
  app = createApp({
    setup() {
      // Vuetify no longer listens to the window once a first application is gone.
      useDisplay().update();
      return () => h(VApp, () => h(view));
    },
  });
  app.use(getActivePinia()!).use(i18n);
  installVuetify(app);
  app.use(router);
  // Deeper than any route: the shell shows no page.
  app.provide(viewDepthKey, 2);
  (window as unknown as { happyDOM: { setViewport: (size: { width: number }) => void } }).happyDOM.setViewport({ width });
  app.mount(root);
  FakeSocket.last.open();
  FakeSocket.last.receive({ type: 'snapshot', topic: 'store', state: { updates: 2, revision: 'a' } });
  FakeSocket.last.receive({ type: 'snapshot', topic: 'system/update', state: toUpdateState(fakeUpdate({ available: fakeAvailable() })) });
  await flushPromises();
  const texts = (selector: string) => [...document.querySelectorAll(selector)].map((found) => found.querySelector('strong')?.textContent ?? found.textContent.trim());
  return { root, texts };
}

describe('the settings page', () => {
  it('lists the pages the account may open, with their counts', async () => {
    const { root, texts } = await mount(SettingsView, ALL);
    expect(texts('.page')).toEqual(['Integrations', 'Users', 'System']);
    expect([...root.querySelectorAll('.page')].map((page) => page.getAttribute('href'))).toEqual(['/settings/integrations', '/settings/users', '/settings/system']);
    expect(texts('.count .d-sr-only')).toEqual(['2 updates available', '1 update available']);
  });

  it('leaves out the others', async () => {
    const { texts } = await mount(SettingsView, ['devices.view', 'users.manage']);
    expect(texts('.page')).toEqual(['Users']);
    expect(texts('.count')).toEqual([]);
  });
});

describe('the navigation', () => {
  const lit = () => document.querySelector('.entry--current')?.getAttribute('href');

  it('ends with the settings, which carry the sum of the counts', async () => {
    const { root, texts } = await mount(ShellView, ALL, '/');
    expect([...root.querySelectorAll('nav a')].map((entry) => entry.getAttribute('href'))).toEqual(['/', '/devices', '/automations', '/log', '/settings']);
    expect(texts('nav .count .d-sr-only')).toEqual(['3 updates available']);
  });

  it('has no settings for who may open none of them', async () => {
    const { root } = await mount(ShellView, ['devices.view', 'history.view'], '/');
    expect(root.querySelector('nav a[href="/settings"]')).toBeNull();
  });

  it.each(['integrations', 'users', 'system'])('stays on the settings on the page %s, whose arrow leads there', async (name) => {
    const { root } = await mount(ShellView, ALL, `/settings/${name}`);
    expect(lit()).toBe('/settings');
    expect(root.querySelector('header a[aria-label="Settings"]')?.getAttribute('href')).toBe('/settings');
  });

  it('puts the log and the settings under "More" on a phone', async () => {
    const { root, texts } = await mount(ShellView, ALL, '/', 375);
    expect([...root.querySelectorAll('nav a')].map((entry) => entry.getAttribute('href'))).toEqual(['/', '/devices', '/automations']);
    expect(texts('nav button .count .d-sr-only')).toEqual(['3 updates available']);
    root.querySelector<HTMLElement>('nav button')!.click();
    await vi.advanceTimersByTimeAsync(300);
    expect([...document.querySelectorAll('.v-list a')].map((entry) => entry.getAttribute('href'))).toEqual(['/log', '/settings', '/settings/account']);
  });
});

describe('the addresses', () => {
  it('lead from the former one of the integrations to the new one, with the query', async () => {
    signIn(...ALL);
    await router.push('/integrations?q=wave');
    expect(router.currentRoute.value.fullPath).toBe('/settings/integrations?q=wave');
  });

  it('open the settings to whoever may open one of their pages', async () => {
    signIn('devices.view', 'system.view');
    await router.push('/settings');
    expect(router.currentRoute.value.name).toBe('settings');
    expect(canOpen(['users.manage', 'system.view'])).toBe(true);
    expect(canOpen(['users.manage'])).toBe(false);
  });

  it('open the audio page to whoever configures devices, though not the other pages', async () => {
    const { texts } = await mount(SettingsView, ['devices.view', 'devices.configure']);
    expect(texts('.page')).toEqual(['Audio']);
    await router.push('/settings/audio');
    expect(router.currentRoute.value.name).toBe('audio');
    await router.push('/settings/system');
    expect(router.currentRoute.value.name).toBe('home');
  });

  it('lead home whoever loses the last of these rights there', async () => {
    const session = signIn('devices.view', 'system.view', 'users.manage');
    await router.push('/settings');
    followSession();
    session.permissions = new Set<Permission>(['devices.view', 'users.manage']);
    await vi.advanceTimersByTimeAsync(50);
    expect(router.currentRoute.value.name).toBe('settings');
    session.permissions = new Set<Permission>(['devices.view']);
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('home'));
    await router.push('/settings');
    expect(router.currentRoute.value.name).toBe('home');
  });
});
