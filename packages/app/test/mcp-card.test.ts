import type { Permission } from '@nexumplus/core/api-types';
import { getActivePinia } from 'pinia';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, type App } from 'vue';
import { VApp } from 'vuetify/components';
import { ApiError } from '../src/api/client.ts';
import { applyLanguage, i18n } from '../src/plugins/i18n.ts';
import { installVuetify } from '../src/plugins/vuetify.ts';
import SystemView from '../src/views/settings/SystemView.vue';
import { flushPromises } from './flush.ts';
import { installFakes, removeFakes, signIn } from './live-setup.ts';

let app: App | undefined;
beforeAll(() => applyLanguage('en'));
beforeEach(installFakes);
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  removeFakes();
});

async function mount({ enabled = false, isSecure = false, permissions = ['system.view', 'system.manage'] as Permission[] } = {}) {
  vi.stubGlobal('isSecureContext', isSecure);
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
  const { api } = signIn(...permissions);
  vi.spyOn(api.system, 'info').mockResolvedValue({ version: '0.1.0', uptime: 1, nodeVersion: 'v26.0.0', platform: 'linux', arch: 'arm64' });
  vi.spyOn(api.settings, 'read').mockResolvedValue({ name: 'Home' });
  vi.spyOn(api.settings, 'networkName').mockResolvedValue({ enabled: false, name: 'nexum', state: 'off', host: null, url: null });
  const read = vi.spyOn(api.mcp, 'settings').mockResolvedValue({ enabled });
  const update = vi.spyOn(api.mcp, 'updateSettings').mockImplementation(async (body) => body);
  app = createApp({ render: () => h(VApp, () => h(SystemView)) });
  app.use(getActivePinia()!).use(i18n);
  installVuetify(app);
  app.mount(document.body.appendChild(document.createElement('div')));
  await flushPromises();
  const card = () => [...document.querySelectorAll<HTMLElement>('.v-card')].find((found) => found.querySelector('h2')?.textContent === 'MCP server');
  return {
    read,
    update,
    card,
    toggle: () => card()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!,
    address: () => card()!.querySelector<HTMLInputElement>('input[readonly]')!,
    copy: () => [...card()!.querySelectorAll('button')].find((button) => /^Cop/.test(button.textContent.trim())),
  };
}

describe('the MCP card', () => {
  it('is only for those who manage the system', async () => {
    const { card, read } = await mount({ permissions: ['system.view'] });
    expect(card()).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });

  it('shows the address, and turns the server on', async () => {
    const { toggle, address, update, copy } = await mount();
    expect(toggle().checked).toBe(false);
    expect(address().value).toBe(`${window.location.origin}/api/v1/mcp`);
    expect(copy()).toBeUndefined();
    toggle().click();
    await flushPromises();
    expect(update).toHaveBeenCalledWith({ enabled: true });
    expect(toggle().checked).toBe(true);
  });

  it('says what went wrong, and stays as the server is', async () => {
    const { toggle, card, update } = await mount({ enabled: true });
    update.mockRejectedValue(new ApiError(403, 'forbidden', 'No'));
    toggle().click();
    await flushPromises();
    expect(card()!.textContent).toContain('Not allowed.');
    expect(toggle().checked).toBe(true);
  });

  it('copies the address where the browser can', async () => {
    const writeText = vi.fn(async () => {});
    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({ writeText } as unknown as Clipboard);
    const { copy } = await mount({ isSecure: true });
    copy()!.click();
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/api/v1/mcp`);
    expect(copy()!.textContent).toContain('Copied');
  });
});
