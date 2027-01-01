import type { AutomationDetails, Permission, Scalar } from '@nexumplus/core/api-types';
import { getActivePinia } from 'pinia';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, provide, ref, type App } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import AutomationCard from '../src/components/cards/AutomationCard.vue';
import { FROZEN } from '../src/composables/device-panel.ts';
import { presentSections, withKeys } from '../src/dashboards/layout.ts';
import { applyLanguage, i18n } from '../src/plugins/i18n.ts';
import { installVuetify } from '../src/plugins/vuetify.ts';
import { FakeSocket } from './fake-socket.ts';
import { flushPromises } from './flush.ts';
import { fakeAutomation, installFakes, removeFakes, signIn } from './live-setup.ts';

let app: App | undefined;
beforeAll(() => applyLanguage('en'));
beforeEach(installFakes);
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  removeFakes();
});

type State = Record<string, Scalar>;
const summary = (changes: State = {}): State => ({
  'one.name': 'Evening',
  'one.order': 0,
  'one.kind': 'rules',
  'one.icon': null,
  'one.enabled': true,
  'one.running': false,
  'one.revision': 'r1',
  'one.startRefusal': null,
  ...changes,
});
const RUNNING: State = {
  running: true,
  'lane.1.now.kind': 'wait',
  'lane.1.now.startedAt': '2026-01-01T00:00:00.000Z',
  'lane.1.now.durationMs': 60_000,
  'lane.1.next.kind': 'finish',
  'lane.1.next.value': 'safe',
};

async function mount({ automation = {}, listed = {}, state = { running: false } }: { automation?: Partial<AutomationDetails>; listed?: State; state?: State } = {}) {
  vi.setSystemTime('2026-01-01T00:00:15.000Z');
  // Dialogs need it, and happy-dom has none.
  vi.stubGlobal('visualViewport', new EventTarget());
  const session = signIn(...(['devices.view', 'automations.start', 'safety.stop'] satisfies Permission[]));
  const { automations } = session.api;
  const one = fakeAutomation('one', { name: 'Evening', ...automation });
  vi.spyOn(automations, 'list').mockResolvedValue([one]);
  vi.spyOn(automations, 'read').mockResolvedValue(one);
  const begin = vi.spyOn(automations, 'start').mockResolvedValue({});
  const stop = vi.spyOn(automations, 'stop').mockResolvedValue({});
  const frozen = ref(false);
  const root = document.body.appendChild(document.createElement('div'));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:id', name: 'automation', component: { render: () => null } }] });
  app = createApp({
    setup() {
      provide(FROZEN, frozen);
      return () => h(AutomationCard, { id: 'one' });
    },
  });
  app.use(getActivePinia()!).use(i18n);
  installVuetify(app);
  app.use(router).mount(root);

  const socket = FakeSocket.last;
  socket.open();
  socket.receive({ type: 'snapshot', topic: 'safety', state: { active: false } });
  socket.receive({ type: 'snapshot', topic: 'automations', state: summary(listed) });
  socket.receive({ type: 'snapshot', topic: 'automation/one', state });
  await flushPromises();
  const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].filter((found) => found.textContent.trim() === text);
  const press = async (element: HTMLElement | undefined) => {
    element!.click();
    await flushPromises();
  };
  return { root, frozen, begin, stop, button, press, socket };
}

describe('the card of an automation', () => {
  it('has the text its author chose on its button', async () => {
    const { button, press, begin } = await mount({ listed: { 'one.startLabel': 'Good evening' } });
    expect(button('Start')).toEqual([]);
    expect(button('Good evening')[0]!.getAttribute('aria-label')).toBe('Good evening, Evening');
    await press(button('Good evening')[0]);
    expect(begin).toHaveBeenCalledExactlyOnceWith('one', { revision: 'r1' });
  });

  it('starts at once when nothing critical moves', async () => {
    const { button, press, begin } = await mount();
    await press(button('Start')[0]);
    expect(begin).toHaveBeenCalledExactlyOnceWith('one', { revision: 'r1' });
  });

  it('asks once, naming what is critical, then starts what was asked about', async () => {
    const { button, press, begin } = await mount({ automation: { confirm: [{ device: 'box', capability: 'lock' }] } });
    await press(button('Start')[0]);
    expect(begin).not.toHaveBeenCalled();
    const dialog = document.querySelector('[role="dialog"], .v-dialog')!;
    expect(dialog.textContent).toContain('Start Evening?');
    expect(dialog.textContent).toContain('lock');
    await press(button('Start').at(-1));
    expect(begin).toHaveBeenCalledExactlyOnceWith('one', { revision: 'r1' });
  });

  it('shows the action in progress, what is left of it, and the one to come', async () => {
    const { root, button, press, stop } = await mount({ automation: { running: true, mayStop: true }, listed: { 'one.running': true }, state: RUNNING });
    expect(root.textContent).toContain('Wait');
    expect(root.textContent).toContain('0:45 left');
    expect(root.textContent).toContain('Finish, back to safe values');
    expect(button('Start')).toEqual([]);
    await press(button('Stop')[0]);
    expect(stop).toHaveBeenCalledWith('one');
  });

  it('offers nothing the server does not', async () => {
    const { root, button } = await mount({ listed: { 'one.startRefusal': 'not_a_starter' } });
    expect(button('Start')).toEqual([]);
    expect(root.textContent).toContain('Not open to your role');
  });

  it('does nothing while its dashboard is arranged', async () => {
    const { frozen, button } = await mount();
    frozen.value = true;
    await flushPromises();
    expect(button('Start')[0]!.disabled).toBe(true);
  });

  it('is left out once its automation is gone', () => {
    const card = (missing: 'automation' | null) => ({ type: 'automation' as const, size: 'normal' as const, automation: 'one', missing });
    const shown = (missing: 'automation' | null) => presentSections(withKeys([{ cards: [card(missing)] }]), () => true).flatMap(({ cards }) => cards);
    expect(shown(null)).toHaveLength(1);
    expect(shown('automation')).toEqual([]);
  });
});
