import type { AccessToken, Permission } from '@nexumplus/core/api-types';
import { getActivePinia } from 'pinia';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, ref, type App, type VNode } from 'vue';
import { VApp } from 'vuetify/components';
import TokenDialog from '../src/components/access/TokenDialog.vue';
import TokenText from '../src/components/access/TokenText.vue';
import { applyLanguage, i18n } from '../src/plugins/i18n.ts';
import { installVuetify } from '../src/plugins/vuetify.ts';
import { flushPromises } from './flush.ts';
import { installFakes, removeFakes, signIn } from './live-setup.ts';

let app: App | undefined;
beforeAll(() => applyLanguage('en'));
beforeEach(() => {
  installFakes();
  vi.stubGlobal('visualViewport', new EventTarget());
});
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  removeFakes();
});

const HELD: Permission[] = ['devices.view', 'devices.control', 'safety.stop', 'safety.release', 'system.view', 'users.manage'];

function fakeToken(changes: Partial<AccessToken> = {}): AccessToken {
  const restrictions = { devices: null, maxSensitivity: null, ceilings: [] };
  const permissions: Permission[] = ['devices.view'];
  return {
    id: 't',
    kind: 'mcp',
    name: 'Voice',
    createdAt: '2026-01-01T00:00:00.000Z',
    lastUsedAt: null,
    permissions,
    restrictions,
    expiresAt: null,
    expired: false,
    effective: { permissions, restrictions, expiresAt: null },
    ...changes,
  };
}

function show(render: () => VNode): void {
  app = createApp({ render: () => h(VApp, render) });
  app.use(getActivePinia()!).use(i18n);
  installVuetify(app);
  app.mount(document.body.appendChild(document.createElement('div')));
}

async function mount(token?: AccessToken) {
  const { api } = signIn(...HELD);
  const create = vi.spyOn(api.tokens, 'create').mockResolvedValue({ token: 'nxt_shown_once', accessToken: fakeToken() });
  const update = vi.spyOn(api.tokens, 'update').mockResolvedValue(fakeToken());
  const open = ref(false);
  show(() => h(TokenDialog, { modelValue: open.value, 'onUpdate:modelValue': (value: boolean) => (open.value = value), token }));
  open.value = true;
  await flushPromises();
  const button = (text: string) => [...document.querySelectorAll('button')].find((found) => found.textContent.trim() === text)!;
  const boxes = () => [...document.querySelectorAll<HTMLLabelElement>('fieldset label')];
  return {
    create,
    update,
    button,
    rights: () => boxes().map((box) => box.textContent.trim()),
    ticked: () => boxes().filter((box) => box.querySelector('input')!.checked).length,
    click: async (text: string) => {
      button(text).click();
      await flushPromises();
    },
    tick: async (permission: Permission) => {
      boxes().find((box) => box.textContent.trim() === i18n.global.t(`permissions.${permission}`))!.querySelector('input')!.click();
      await flushPromises();
    },
    type: async (value: string) => {
      const input = document.querySelector<HTMLInputElement>('input[maxlength="64"]')!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      await flushPromises();
    },
    submit: async () => {
      document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await flushPromises();
    },
  };
}

const textOf = (permission: Permission) => i18n.global.t(`permissions.${permission}`);

describe('the dialog of a new token', () => {
  it('asks for the kind first, then shows what that kind can hold, with nothing ticked', async () => {
    const { rights, ticked, click, button } = await mount();
    expect([rights(), document.querySelector('input')]).toEqual([[], null]);
    expect(button('Create').disabled).toBe(true);
    await click('MCP');
    expect(rights()).toEqual((['devices.view', 'devices.control', 'safety.stop', 'automations.start', 'history.view'] as const).map(textOf));
    expect(ticked()).toBe(0);
    await click('API');
    expect(rights()).toContain(textOf('safety.release'));
    expect(rights()).not.toContain(textOf('users.manage'));
    expect(ticked()).toBe(0);
  });

  it('is not sent before a right is ticked, and drops those the other kind cannot hold', async () => {
    const { create, button, click, tick, type, submit } = await mount();
    await click('API');
    await type('Voice');
    await submit();
    expect(create).not.toHaveBeenCalled();
    await tick('safety.release');
    expect(button('Create').disabled).toBe(false);
    await click('MCP');
    expect(button('Create').disabled).toBe(true);
    await tick('devices.view');
    await submit();
    expect(create.mock.calls).toEqual([[{ kind: 'mcp', name: 'Voice', permissions: ['devices.view'] }]]);
    expect(document.querySelector<HTMLInputElement>('input[readonly]')!.value).toBe('nxt_shown_once');
  });
});

describe('the dialog of a token', () => {
  it('shows its kind, which does not change, and keeps one right at least', async () => {
    const { update, button, rights, tick, submit } = await mount(fakeToken());
    expect(button('API')).toBeUndefined();
    expect(document.querySelector('form')!.textContent).toContain('MCP');
    expect(rights()).not.toContain(textOf('safety.release'));
    await tick('devices.view');
    expect(button('Save').disabled).toBe(true);
    await tick('safety.stop');
    await submit();
    expect(update.mock.calls).toEqual([['t', { permissions: ['safety.stop'] }]]);
  });

  it('is told apart in a list', () => {
    signIn(...HELD);
    show(() => h('div', (['api', 'mcp'] as const).map((kind) => h(TokenText, { token: fakeToken({ kind }) }))));
    expect([...document.querySelectorAll('.metas:nth-child(2) span:first-child')].map((found) => found.textContent)).toEqual(['API', 'MCP']);
  });
});
