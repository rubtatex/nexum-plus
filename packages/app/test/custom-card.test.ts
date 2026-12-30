import type { Capability } from '@nexumplus/core/api-types';
import type { CardContext } from '@nexumplus/sdk/card';
import { getActivePinia } from 'pinia';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, provide, ref, type App } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { cardModules } from '../src/cards/modules.ts';
import CustomCard from '../src/components/cards/CustomCard.vue';
import { FROZEN } from '../src/composables/device-panel.ts';
import { applyLanguage, i18n } from '../src/plugins/i18n.ts';
import { installVuetify } from '../src/plugins/vuetify.ts';
import { FakeSocket } from './fake-socket.ts';
import { flushPromises } from './flush.ts';
import { fakeDevice, installFakes, removeFakes, signIn } from './live-setup.ts';

const LEVEL: Capability = { key: 'level', name: 'Level', kind: 'number', role: 'other', sensitivity: 'low', safeValue: 0, min: 0, max: 100, step: 1 };

class Dial extends HTMLElement {
  static last: Dial;
  given!: CardContext;
  set context(context: CardContext) {
    Dial.last = this;
    this.given = context;
  }
}
customElements.define('test-dial', Dial);

let app: App | undefined;
beforeAll(() => applyLanguage('en'));
beforeEach(installFakes);
afterEach(() => {
  app?.unmount();
  vi.restoreAllMocks();
  removeFakes();
});

async function mount(load: () => Promise<typeof Dial> = async () => Dial) {
  const session = signIn('devices.view', 'devices.control', 'safety.stop');
  const box = fakeDevice('box', { capabilities: [LEVEL] });
  vi.spyOn(session.api.devices, 'list').mockResolvedValue([box]);
  vi.spyOn(session.api.devices, 'read').mockResolvedValue(box);
  vi.spyOn(session.api.translations, 'read').mockResolvedValue({});
  vi.spyOn(cardModules, 'load').mockImplementation(load);
  const frozen = ref(false);
  const root = document.createElement('div');
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:id', name: 'device', component: { render: () => null } }],
  });
  app = createApp({
    setup() {
      provide(FROZEN, frozen);
      return () => h(CustomCard, { id: 'box', module: '/dial.js', config: undefined });
    },
  });
  app.use(getActivePinia()!).use(i18n);
  installVuetify(app);
  app.use(router).mount(root);

  const socket = FakeSocket.last;
  socket.open();
  const snapshot = (topic: string, state: Record<string, string | number | boolean | null>) =>
    socket.receive({ type: 'snapshot', topic, state });
  snapshot('devices', { 'box.name': 'Box', 'box.available': true, 'box.active': false });
  snapshot('access', { 'box.configure': true, 'box.level.refusal': null, 'box.level.max': null, 'box.level.maxFrom': null });
  snapshot('safety', { active: false });
  snapshot('device/box', { name: 'Box', available: true, revision: 1, 'capability.level': 0 });
  await flushPromises();
  const patch = async (topic: string, changes: Record<string, string | number | boolean | null>) => {
    socket.receive({ type: 'patch', topic, changes, removed: [] });
    await flushPromises();
  };
  const place = () => root.querySelector<HTMLElement>('.place');
  const commands = () => socket.sent.filter(({ type }) => type === 'command');
  return { root, frozen, socket, patch, place, commands };
}

const attempt = (value: number) =>
  Dial.last.given.send({ capability: 'level', value }).then(
    () => undefined,
    (error: { code: string }) => error.code,
  );

describe('a custom card in the page', () => {
  it('sends through the connection of the page', async () => {
    const { place, commands } = await mount();
    expect(place()?.querySelector('test-dial')).toBe(Dial.last);
    expect(place()?.hasAttribute('inert')).toBe(false);
    void attempt(10);
    await flushPromises();
    expect(commands()).toEqual([expect.objectContaining({ device: 'box', capability: 'level', value: 10 })]);
  });

  it('is inert and sends nothing while it is being arranged', async () => {
    const { place, commands, frozen } = await mount();
    frozen.value = true;
    await flushPromises();
    expect(place()?.hasAttribute('inert')).toBe(true);
    expect(await attempt(10)).toBe('cancelled');
    expect(commands()).toEqual([]);
  });

  it('is inert during a general stop', async () => {
    const { place, commands, patch } = await mount();
    await patch('safety', { active: true });
    expect(place()?.hasAttribute('inert')).toBe(true);
    expect(await attempt(10)).toBe('general_stop_active');
    expect(commands()).toEqual([]);
  });

  it('is inert while its device is unavailable, and comes back with it', async () => {
    const { place, patch } = await mount();
    await patch('device/box', { available: false });
    expect(place()?.hasAttribute('inert')).toBe(true);
    expect(await attempt(10)).toBe('device_unavailable');
    await patch('device/box', { available: true });
    expect(place()?.hasAttribute('inert')).toBe(false);
  });

  it('is inert once the connection is lost', async () => {
    const { place, socket } = await mount();
    socket.drop(1006);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(place()?.hasAttribute('inert')).toBe(true);
    expect(await attempt(10)).toBe('disconnected');
  });

  it('gives way to the plain card of its device when it fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { root, place } = await mount(() => Promise.reject(new TypeError('offline')));
    expect(place()).toBeNull();
    expect(root.textContent).toContain('Box');
    expect(root.textContent).toContain('Level');
  });
});
