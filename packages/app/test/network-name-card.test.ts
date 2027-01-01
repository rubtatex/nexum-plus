import type { NetworkName } from '@nexumplus/core/api-types';
import { getActivePinia } from 'pinia';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, type App } from 'vue';
import { VApp } from 'vuetify/components';
import NetworkNameCard from '../src/components/system/NetworkNameCard.vue';
import { applyLanguage, i18n } from '../src/plugins/i18n.ts';
import { installVuetify } from '../src/plugins/vuetify.ts';
import { flushPromises } from './flush.ts';
import { installFakes, removeFakes, signIn } from './live-setup.ts';

let app: App | undefined;
beforeAll(() => applyLanguage('en'));
beforeEach(installFakes);
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  removeFakes();
});

const HELD: NetworkName = { enabled: true, name: 'nexum', state: 'held', host: 'nexum-2.local', url: 'http://nexum-2.local:8642' };
const without = (state: NetworkName['state'], enabled = true): NetworkName => ({ enabled, name: 'nexum', state, host: null, url: null });

async function mount(...answers: NetworkName[]) {
  const { api } = signIn('system.view', 'system.manage');
  const read = vi.spyOn(api.settings, 'networkName').mockImplementation(async () => (answers.length > 1 ? answers.shift()! : answers[0]!));
  const update = vi.spyOn(api.settings, 'updateNetworkName').mockResolvedValue({ ...HELD, name: 'salon', host: 'salon.local', url: 'http://salon.local:8642' });
  app = createApp({ render: () => h(VApp, () => h(NetworkNameCard)) });
  app.use(getActivePinia()!).use(i18n);
  installVuetify(app);
  app.mount(document.body.appendChild(document.createElement('div')));
  await flushPromises();
  const field = () => document.querySelector<HTMLInputElement>('input[type="text"]')!;
  return {
    read,
    update,
    field,
    text: () => document.body.textContent,
    link: () => document.querySelector('a'),
    toggle: () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!,
    rename: async (value: string) => {
      field().value = value;
      field().dispatchEvent(new Event('input'));
      await flushPromises();
      document.querySelector('form')!.requestSubmit();
      await flushPromises();
    },
  };
}

describe('the card of the network name', () => {
  it('shows the name wanted, and the address of the one held', async () => {
    const { field, link } = await mount(HELD);
    expect(field().value).toBe('nexum');
    expect(link()!.getAttribute('href')).toBe('http://nexum-2.local:8642');
    expect(link()!.textContent).toBe('http://nexum-2.local:8642');
  });

  it('says why there is no address', async () => {
    const { text, link } = await mount(without('local_only'));
    expect(link()).toBeNull();
    expect(text()).toContain('This machine only');
  });

  it('renames, then shows the new address', async () => {
    const { rename, update, link } = await mount(HELD);
    await rename('-salon');
    await rename('Salon');
    expect(update).not.toHaveBeenCalled();
    await rename('salon');
    expect(update).toHaveBeenCalledWith({ name: 'salon' });
    expect(link()!.textContent).toBe('http://salon.local:8642');
  });

  it('turns off', async () => {
    const { toggle, update, text } = await mount(HELD);
    update.mockResolvedValue(without('off', false));
    toggle().click();
    await flushPromises();
    expect(update).toHaveBeenCalledWith({ enabled: false });
    expect(toggle().checked).toBe(false);
    expect(text()).toContain('Off');
  });

  it('reads again while the server is asking', async () => {
    const { read, link, text } = await mount(without('probing'), HELD);
    expect(text()).toContain('Checking…');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(link()).not.toBeNull();
  });
});
