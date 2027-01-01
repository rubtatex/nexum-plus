import type { Permission } from '@nexumplus/core/api-types';
import { getActivePinia } from 'pinia';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, ref, type App } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { VApp } from 'vuetify/components';
import { ApiError } from '../src/api/client.ts';
import AppDialog from '../src/components/AppDialog.vue';
import { stopPlace } from '../src/composables/page-stop.ts';
import { applyLanguage, i18n } from '../src/plugins/i18n.ts';
import { installVuetify } from '../src/plugins/vuetify.ts';
import { useSafetyStore } from '../src/stores/safety.ts';
import ShellView from '../src/views/ShellView.vue';
import { FakeSocket } from './fake-socket.ts';
import { flushPromises } from './flush.ts';
import { fakeDevice, installFakes, removeFakes, signIn } from './live-setup.ts';

let app: App | undefined;
beforeAll(() => applyLanguage('en'));
beforeEach(() => {
  installFakes();
  // Without a layout, nothing would count as drawn, and so as reached by Tab.
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 1, 1)] as unknown as DOMRectList);
});
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  removeFakes();
});

const PAGES = ['home', 'devices', 'automations', 'log', 'settings', 'account'];
const PLACE = { top: 28, left: 700, width: 150, height: 48 };

/** The shell, and two dialogs of a page, the second above the first. */
async function mount({ persistent = false, permissions = ['devices.view', 'safety.stop'] as Permission[] } = {}) {
  vi.stubGlobal('visualViewport', new EventTarget());
  const { api } = signIn(...permissions);
  vi.spyOn(api.devices, 'list').mockResolvedValue([fakeDevice('box')]);
  const stop = vi.spyOn(useSafetyStore(), 'stop').mockResolvedValue();
  const first = ref(false);
  const second = ref(false);
  const isThere = ref(true);
  const dialog = (title: string, open: typeof first) =>
    h(
      AppDialog,
      { title, persistent, modelValue: open.value, 'onUpdate:modelValue': (value: boolean) => (open.value = value) },
      { actions: () => [h('button', { class: 'cancel' }, 'Cancel'), h('button', { class: 'save' }, 'Save')] },
    );
  const root = document.body.appendChild(document.createElement('div'));
  const router = createRouter({
    history: createMemoryHistory(),
    routes: PAGES.map((name) => ({ path: name === 'home' ? '/' : `/${name}`, name, component: { render: () => null }, meta: { access: 'signed-in' as const } })),
  });
  app = createApp({ render: () => h(VApp, () => [h(ShellView), isThere.value ? [dialog('First', first), dialog('Second', second)] : []]) });
  app.use(getActivePinia()!).use(i18n);
  installVuetify(app);
  app.use(router).mount(root);
  const socket = FakeSocket.last;
  socket.open();
  socket.receive({ type: 'snapshot', topic: 'devices', state: { 'box.name': 'Box', 'box.available': true } });
  await flushPromises();
  vi.spyOn(document.querySelector<HTMLElement>('.holder')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(PLACE.left, PLACE.top, PLACE.width, PLACE.height));

  const settle = () => vi.advanceTimersByTimeAsync(600);
  const set = async (open: typeof first, value: boolean) => {
    open.value = value;
    await settle();
  };
  const buttons = () => [...document.querySelectorAll<HTMLElement>('button.stop')];
  const layer = () => buttons()[0]?.closest('.v-dialog')?.getAttribute('aria-label');
  const tab = (shiftKey = false) => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true }));
    return document.activeElement;
  };
  return { first, second, isThere, stop, socket, set, settle, buttons, layer, tab };
}

describe('a dialog', () => {
  it('draws no general stop of its own, where the page has none', async () => {
    const { first, set, buttons } = await mount({ permissions: ['devices.view'] });
    await set(first, true);
    expect(document.querySelectorAll('.v-dialog .stop')).toHaveLength(0);
    // The one of the page, which cannot be used.
    expect(buttons()).toHaveLength(1);
    expect(document.querySelector('.v-dialog > .v-overlay__content')!.children[0]!.classList).toContain('v-card');
  });

  it('says to a screen reader that everything is stopped', async () => {
    const { first, set, socket, settle } = await mount();
    await set(first, true);
    const state = document.querySelector('.v-dialog [role=status]')!;
    expect(state.textContent).toBe('');
    socket.receive({ type: 'snapshot', topic: 'safety', state: { active: true, stoppedAt: null, stoppedById: null, stoppedByName: null } });
    await settle();
    expect(state.textContent).toBe('Everything is stopped');
  });
});

describe('the general stop of the page', () => {
  const SAFETY = { active: true, stoppedAt: null, stoppedById: null, stoppedByName: null };

  it.each([false, true])('shows that everything is stopped (over a dialog: %s)', async (isOver) => {
    const { first, set, settle, socket, buttons, stop } = await mount();
    if (isOver) await set(first, true);
    const [button] = buttons();
    const look = () => [button!.textContent.trim(), button!.classList.contains('stop--active'), button!.classList.contains('bg-danger')];
    expect(look()).toEqual(['Stop everything', false, true]);
    expect(button!.hasAttribute('aria-label')).toBe(false);

    const receive = async (state: object) => {
      socket.receive({ type: 'snapshot', topic: 'safety', state: { ...SAFETY, ...state } });
      await settle();
    };
    await receive({ 'device.box': 'pending' });
    expect(look()).toEqual(['Stopping…', true, false]);
    await receive({ 'device.box': 'confirmed' });
    expect(look()).toEqual(['Stopped', true, false]);
    expect(button!.getAttribute('aria-label')).toBe('Stopped – Stop everything again');
    // Said once: by the dialog when there is one, else by the notice.
    expect(button!.closest('[role=status], [aria-live]')).toBeNull();
    expect(document.querySelectorAll('.v-dialog [role=status]')).toHaveLength(isOver ? 1 : 0);

    button!.click();
    expect(stop).toHaveBeenCalledOnce();

    await receive({ active: false });
    expect(look()).toEqual(['Stop everything', false, true]);
  });

  it.each(['not_sent', 'unconfirmed'])('shows that a device may still be running (%s)', async (outcome) => {
    const { first, set, settle, socket, buttons, stop } = await mount();
    await set(first, true);
    const [button] = buttons();
    const receive = async (state: object) => {
      socket.receive({ type: 'snapshot', topic: 'safety', state: { ...SAFETY, ...state } });
      await settle();
    };
    const icon = () => button!.querySelector('svg')!.getAttribute('data-icon');
    const said = () => [...document.querySelectorAll('.v-dialog [role=status]')].map(({ textContent }) => textContent);

    await receive({ 'device.box': outcome, 'device.other': 'pending' });
    expect(button!.textContent.trim()).toBe('Stopping…');
    expect(icon()).toBe('hand');

    await receive({ 'device.box': outcome });
    expect(button!.textContent.trim()).toBe('Stop incomplete');
    expect(button!.classList).toContain('stop--active');
    expect(icon()).toBe('triangle-exclamation');
    expect(button!.getAttribute('aria-label')).toBe('Stop incomplete – Stop everything again');
    expect(said()).toEqual(['Stop incomplete']);
    button!.click();
    expect(stop).toHaveBeenCalledOnce();

    await receive({ 'device.box': 'confirmed' });
    expect(button!.textContent.trim()).toBe('Stopped');
    expect(icon()).toBe('hand');
    expect(said()).toEqual(['Everything is stopped']);

    await receive({ 'device.box': outcome });
    useSafetyStore().stopError = new ApiError(0, 'unreachable', '');
    await settle();
    expect(button!.textContent.trim()).toBe('Stop everything again');
    expect(icon()).toBe('hand');
  });

  it('asks to stop again when the stop was not sent, even while stopped', async () => {
    const { settle, socket, buttons } = await mount();
    socket.receive({ type: 'snapshot', topic: 'safety', state: SAFETY });
    useSafetyStore().stopError = new ApiError(0, 'unreachable', '');
    await settle();
    const [button] = buttons();
    expect(button!.textContent.trim()).toBe('Stop everything again');
    expect(button!.classList).not.toContain('stop--active');
  });

  it('is drawn over the dialog at the same place, then goes back', async () => {
    const { first, set, buttons, layer } = await mount();
    const [button] = buttons();
    expect(button!.closest('header')).not.toBeNull();
    await set(first, true);
    expect(buttons()).toEqual([button]);
    expect(layer()).toBe('First');
    // Beside what moves and fades, not in it.
    expect(button!.closest('.v-overlay__content')).toBeNull();
    expect(button!.closest<HTMLElement>('.place')!.style).toMatchObject({ top: '28px', left: '700px', width: '150px', height: '48px' });
    await set(first, false);
    expect(button!.closest('header')).not.toBeNull();
    expect(button!.closest('.place')!.getAttribute('style') ?? '').toBe('');
    expect(stopPlace.value).toBeUndefined();
  });

  it.each([false, true])('works without closing the dialog (persistent: %s)', async (persistent) => {
    const { first, set, settle, buttons, stop } = await mount({ persistent });
    await set(first, true);
    const [button] = buttons();
    button!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    button!.click();
    await settle();
    expect(stop).toHaveBeenCalledOnce();
    expect(first.value).toBe(true);
  });

  it('is reached with Tab, between the last control and the first', async () => {
    const { first, set, tab, buttons } = await mount();
    await set(first, true);
    const [button] = buttons();
    const control = (name: string) => document.querySelector<HTMLElement>(`.v-dialog .${name}`)!;
    control('save').focus();
    expect(tab()).toBe(button);
    expect(tab()).toBe(control('cancel'));
    expect(tab(true)).toBe(button);
    expect(tab(true)).toBe(control('save'));
  });

  it('keeps the focus when the dialog closes', async () => {
    const { first, set, buttons } = await mount();
    await set(first, true);
    buttons()[0]!.focus();
    await set(first, false);
    expect(document.activeElement).toBe(buttons()[0]);
  });

  it('is over the dialog in front', async () => {
    const { first, second, set, layer } = await mount();
    await set(first, true);
    await set(second, true);
    expect(layer()).toBe('Second');
    await set(second, false);
    expect(layer()).toBe('First');
  });

  it('comes back when the page goes with its dialog open', async () => {
    const { first, isThere, set, settle, buttons } = await mount();
    await set(first, true);
    isThere.value = false;
    await settle();
    expect(buttons()).toHaveLength(1);
    expect(buttons()[0]!.closest('header')).not.toBeNull();
  });
});
