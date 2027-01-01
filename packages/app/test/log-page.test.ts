import type { ErasedHistory, HistoryPoints, HistorySeries, HistorySettings, LogLine, LogPage, Permission, Scalar } from '@nexumplus/core/api-types';
import { getActivePinia } from 'pinia';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, ref, type App, type Component } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { VApp } from 'vuetify/components';
import { groupPermissions, TOKEN_PERMISSIONS } from '../src/access/permissions.ts';
import { ApiError } from '../src/api/client.ts';
import AutomationRuns from '../src/components/history/AutomationRuns.vue';
import DeviceHistory from '../src/components/history/DeviceHistory.vue';
import { applyLanguage, i18n } from '../src/plugins/i18n.ts';
import { installVuetify } from '../src/plugins/vuetify.ts';
import { router as appRouter } from '../src/router/index.ts';
import { useLiveStore } from '../src/stores/live.ts';
import DeviceView from '../src/views/DeviceView.vue';
import LogView from '../src/views/LogView.vue';
import SystemView from '../src/views/settings/SystemView.vue';
import ShellView from '../src/views/ShellView.vue';
import { FakeSocket } from './fake-socket.ts';
import { flushPromises } from './flush.ts';
import { fakeDevice, fakeLine, installFakes, removeFakes, signIn, toLogState } from './live-setup.ts';

let app: App | undefined;
/** Those that look at elements, to say that one is on screen or not. */
let looking: { element: Element; tell: (isThere: boolean, top?: number) => void }[] = [];

beforeAll(() => applyLanguage('en'));
beforeEach(() => {
  installFakes();
  looking = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private readonly callback: (entries: unknown[]) => void;
      constructor(callback: (entries: unknown[]) => void) {
        this.callback = callback;
      }
      observe(element: Element) {
        looking.push({ element, tell: (isIntersecting, top = 0) => this.callback([{ isIntersecting, boundingClientRect: { top } }]) });
      }
      disconnect() {
        // Nothing is told by itself.
      }
      unobserve() {
        // Nothing is told by itself.
      }
    },
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
});
afterEach(() => {
  app?.unmount();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  removeFakes();
});

const PAGES = ['home', 'devices', 'automations', 'log', 'settings', 'integrations', 'system', 'users', 'account'];
const page = (lines: LogLine[], next: number | null = null): LogPage => ({ lines, next });
const SERIES: HistorySeries = { device: 'box', source: 'capability', key: 'power', name: 'Power', kind: 'level', unit: '%', min: 0, max: 100, firstAt: '2026-01-01T00:00:00.000Z', lastAt: '2026-01-01T12:00:00.000Z' };
const SETTINGS: HistorySettings = {
  recording: true,
  days: 30,
  bytes: 1024 * 1024,
  maxBytes: 200 * 1024 * 1024,
  oldestLineAt: '2026-01-01T00:00:00.000Z',
  oldestPointAt: null,
  problem: null,
};

interface Options {
  view?: Component;
  props?: Record<string, unknown>;
  permissions?: Permission[];
  lines?: LogLine[];
  next?: number | null;
  live?: LogLine[];
  state?: Record<string, Scalar>;
  address?: string;
}

async function mount({ view = LogView, props = {}, permissions = ['devices.view', 'history.view'], lines = [], next = null, live = [], state = {}, address = '/log' }: Options) {
  vi.setSystemTime('2026-01-01T13:00:00.000Z');
  vi.stubGlobal('visualViewport', new EventTarget());
  const { api } = signIn(...permissions);
  const box = fakeDevice('box', { name: 'Box' });
  vi.spyOn(api.devices, 'list').mockResolvedValue([box]);
  vi.spyOn(api.automations, 'list').mockResolvedValue([]);
  vi.spyOn(api.tokens, 'list').mockResolvedValue([]);
  vi.spyOn(api.system, 'info').mockRejectedValue(new ApiError(503, 'x', ''));
  vi.spyOn(api.settings, 'read').mockResolvedValue({ name: 'Home' });
  vi.spyOn(api.settings, 'networkName').mockResolvedValue({ enabled: false, name: 'nexum', state: 'off', host: null, url: null });
  const points: HistoryPoints = { series: SERIES, stepMs: 60_000, points: [{ at: '2026-01-01T12:00:00.000Z', lowest: 10, highest: 30, mean: 20, last: 25 }] };
  const calls = {
    read: vi.spyOn(api.log, 'read').mockResolvedValue(page(lines, next)),
    series: vi.spyOn(api.history, 'series').mockResolvedValue([SERIES]),
    points: vi.spyOn(api.history, 'points').mockResolvedValue(points),
    settings: vi.spyOn(api.history, 'settings').mockResolvedValue(SETTINGS),
    updateSettings: vi.spyOn(api.history, 'updateSettings').mockImplementation((body) => Promise.resolve({ ...SETTINGS, ...body })),
    erase: vi.spyOn(api.history, 'erase').mockResolvedValue({ lines: 1_200, points: 1 } satisfies ErasedHistory),
  };
  const root = document.body.appendChild(document.createElement('div'));
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      ...PAGES.map((name) => ({ path: name === 'home' ? '/' : `/${name}`, name })),
      { path: '/devices/:id', name: 'device' },
      { path: '/automations/:id', name: 'automation' },
    ].map((route) => ({ ...route, component: { render: () => null }, meta: { access: 'signed-in' as const } })),
  });
  await router.push(address);
  app = createApp({ render: () => h(VApp, () => h(view, props)) });
  app.use(getActivePinia()!).use(i18n);
  installVuetify(app);
  app.use(router).mount(root);
  useLiveStore();
  const socket = FakeSocket.last;
  socket.open();
  const snapshot = async (now: LogLine[], also: Record<string, Scalar> = {}) => {
    socket.receive({ type: 'snapshot', topic: 'log', state: toLogState(now, { ...state, ...also }) });
    await flushPromises();
  };
  socket.receive({ type: 'snapshot', topic: 'devices', state: { 'box.name': 'Box', 'box.available': true } });
  await snapshot(live);
  await vi.advanceTimersByTimeAsync(50);

  const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
  const button = (text: string) => all('button, a').filter((found) => found.textContent.trim() === text);
  const press = async (element: HTMLElement | undefined) => {
    element!.click();
    await vi.advanceTimersByTimeAsync(300);
  };
  const labelled = (label: string) => all('button').find((found) => found.getAttribute('aria-label') === label);
  const patch = async (changes: Record<string, Scalar>) => {
    socket.receive({ type: 'patch', topic: 'log', changes, removed: [] });
    await flushPromises();
  };
  const rows = () => all('li.line').map((row) => row.textContent.replaceAll(/\s+%/g, '%'));
  return { ...calls, router, socket, root, all, button, press, labelled, patch, snapshot, rows };
}

describe('what a line says', () => {
  const cases: [string, Partial<LogLine>, string[], string[]?][] = [
    ['one value', {}, ['Box', 'Power', '5%', 'Ange'], ['command']],
    ['many values', { first: 5, last: 12, lowest: 2, highest: 40, count: 8, until: '2026-01-01T12:00:21.000Z' }, ['5% → 12%', '2% to 40%', '8 commands', 'until']],
    ['a range already told by its ends', { first: 5, last: 12, lowest: 5, highest: 12, count: 8 }, ['5% → 12%'], ['5% to 12%']],
    ['a token, with its account', { by: 'token', tokenName: 'Voice' }, ['Voice (Ange)']],
    ['an automation, with whose rights', { by: 'automation', byAutomationId: 'evening', byAutomationName: 'Evening' }, ['Evening', 'Rights: Ange']],
    ['a refusal, with what was asked for', { outcome: 'refused', code: 'general_stop_active' }, ['Refused: General stop', 'asked 5%']],
    ['a command that was not allowed', { outcome: 'refused', code: 'forbidden', capability: null, capabilityName: null, first: null, last: null, lowest: null, highest: null }, ['Refused: Not allowed'], ['asked']],
    ['a code of later', { outcome: 'refused', code: 'brand_new' }, ['Refused: brand_new']],
    ['a limit', { limitedBy: 'device', limitedCount: 1, count: 4, requested: 90, outcome: 'limited' }, ['Limited by the device (1 of 4)', 'asked 90%']],
    ['a failure', { outcome: 'failed', code: 'command_refused', failedCount: 1, count: 2 }, ['Failed: ', '(1 of 2)']],
    ['a pattern', { kind: 'pattern', patternPoints: 3, patternLoop: true, lowest: 5, highest: 70, last: 70 }, ['Pattern', '3 points', '5% to 70%']],
    ['the end of a pattern', { kind: 'pattern_end', first: 0, last: 0 }, ['End of the pattern']],
    ['lines that were not kept', { kind: 'not_kept', count: 12, deviceId: null, deviceName: null, capability: null, first: null, last: null, by: null, outcome: null }, ['12 lines not kept']],
  ];
  it.each(cases)('says %s', async (_what, changes, expected, unexpected = []) => {
    const { rows } = await mount({ lines: [fakeLine(1, changes)] });
    for (const text of expected) expect(rows()[0]).toContain(text);
    for (const text of unexpected) expect(rows()[0]).not.toContain(text);
  });

  const about = { automationId: 'evening', automationName: 'Evening', run: 'r', deviceId: null, deviceName: null, capability: null, capabilityName: null, first: null, last: null, lowest: null, highest: null };
  it.each([
    ['its start', { kind: 'automation_started', by: 'trigger', trigger: '/triggers/1', outcome: null }, ['Evening', 'Started', 'trigger 2']],
    ['its end', { kind: 'automation_ended', by: null, outcome: 'completed' }, ['Evening', 'Completed']],
    ['its failure', { kind: 'automation_ended', by: null, outcome: 'failed', code: 'active_too_long' }, ['Evening', 'Failed', 'Active for too long']],
    ['what was taken from it', { kind: 'automation_taken', outcome: null, deviceId: 'box', deviceName: 'Box', capability: 'power', capabilityName: 'Power' }, ['Evening', 'Taken back by hand', 'Box', 'Power', 'Ange']],
  ] satisfies [string, Partial<LogLine>, string[]][])('says of an automation %s', async (_what, changes, expected) => {
    const { rows } = await mount({ lines: [fakeLine(1, { ...about, ...changes })] });
    for (const text of expected) expect(rows()[0]?.toLowerCase()).toContain(text.toLowerCase());
  });

  it('shows names as text, and links only to what is still there', async () => {
    const { all, rows } = await mount({ lines: [fakeLine(2), fakeLine(1, { deviceId: 'gone', deviceName: '<b>Gone</b>' })] });
    expect(rows()[1]).toContain('<b>Gone</b>');
    expect(all('li.line b')).toEqual([]);
    expect(all('li.line a').map((link) => link.getAttribute('href'))).toEqual(['/devices/box']);
  });
});

describe('the page of the log', () => {
  it('puts live lines over what was read, and draws again only the one that grows', async () => {
    const { rows, all, patch } = await mount({ lines: [fakeLine(2), fakeLine(1)], live: [fakeLine(1), fakeLine(2)] });
    expect(rows()).toHaveLength(2);
    const [second, first] = all('li.line');
    const seen: Node[] = [];
    const observer = new MutationObserver((changes) => seen.push(...changes.map(({ target }) => target)));
    observer.observe(all('.days')[0]!, { subtree: true, childList: true, characterData: true, attributes: true });
    await patch({ 'line.2.last': 44, 'line.2.highest': 44, 'line.2.count': 2, 'line.2.growing': true });
    observer.disconnect();
    expect(rows()[0]).toContain('5% → 44%');
    expect(all('li.line')).toEqual([second, first]);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((node) => second!.contains(node))).toBe(true);
    await patch(toLogState([fakeLine(3)]));
    expect(rows()).toHaveLength(3);
    expect(all('li.line').slice(1)).toEqual([second, first]);
  });

  it('holds new lines back from someone who reads further down', async () => {
    const { rows, button, press, patch } = await mount({ lines: [fakeLine(1)], live: [fakeLine(1)] });
    vi.stubGlobal('scrollTo', vi.fn());
    const top = looking.find(({ element }) => element.classList.contains('top'))!;
    top.tell(false, -500);
    await patch(toLogState([fakeLine(2), fakeLine(3)]));
    expect(rows()).toHaveLength(1);
    await press(button('2 new lines')[0]);
    expect(rows()).toHaveLength(3);
    expect(button('2 new lines')).toEqual([]);
  });

  it('reads all of it again when something was erased', async () => {
    const { rows, read, snapshot } = await mount({ lines: [fakeLine(1)], live: [fakeLine(1)] });
    read.mockClear().mockResolvedValue(page([]));
    await snapshot([], { revision: 2 });
    expect(read).toHaveBeenCalledOnce();
    expect(rows()).toEqual([]);
  });

  it('goes on from the last line', async () => {
    const { rows, read, button, press } = await mount({ lines: [fakeLine(9)], next: 9, live: [fakeLine(9)] });
    read.mockClear().mockResolvedValue(page([fakeLine(8)]));
    await press(button('Show more')[0]);
    expect(read).toHaveBeenCalledExactlyOnceWith({ limit: 50, before: 9 });
    expect(rows()).toHaveLength(2);
    expect(button('Show more')).toEqual([]);
  });

  it('asks for what the address says, and leaves other live lines out', async () => {
    const { rows, read, patch, button, press, router, root } = await mount({ address: '/log?device=box&outcome=refused', live: [fakeLine(1)] });
    expect(read).toHaveBeenLastCalledWith({ device: 'box', outcome: ['refused'], limit: 50 });
    expect(root.textContent).toContain('No line');
    await patch(toLogState([fakeLine(2), fakeLine(3, { outcome: 'refused', code: 'forbidden' })]));
    expect(rows()).toHaveLength(1);
    read.mockClear();
    await press(button('Remove the filters')[0]);
    expect(router.currentRoute.value.fullPath).toBe('/log');
    expect(read).toHaveBeenCalledExactlyOnceWith({ limit: 50 });
  });

  it('says what state it is in', async () => {
    const { root, snapshot, button } = await mount({ permissions: ['history.view', 'system.view'] });
    expect(root.textContent).toContain('Nothing recorded');
    await snapshot([], { recording: false });
    expect(root.textContent).toContain('Recording is off');
    expect(button('Settings')).toEqual([]);
    await snapshot([], { problem: 'damaged' });
    expect(root.textContent).toContain('Damaged file');
  });

  it('shows the way to the settings to who may change them, and why it could not be read', async () => {
    const { root, button, read, patch } = await mount({ permissions: ['history.view', 'history.manage', 'system.view'], state: { recording: false } });
    expect(button('Settings')).toHaveLength(1);
    read.mockRejectedValue(new ApiError(503, 'history_unavailable', ''));
    await patch({ revision: 5 });
    expect(root.querySelector('.alert')).not.toBeNull();
  });

  it('leaves the topic with the page', async () => {
    const { socket } = await mount({});
    app!.unmount();
    app = undefined;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(socket.sent.filter(({ topic }) => topic === 'log').map(({ type }) => type)).toEqual(['subscribe', 'unsubscribe']);
    expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
  });
});

describe('who may read the log', () => {
  it('has an entry in the navigation, and others neither that nor the route', async () => {
    const { root, read } = await mount({ view: ShellView, address: '/' });
    expect(root.querySelector('nav a[href="/log"]')).not.toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(appRouter.resolve('/log').meta.access).toBe('history.view');
  });

  it('is asked: without the right there is no entry', async () => {
    const { root } = await mount({ view: ShellView, address: '/', permissions: ['devices.view'] });
    expect(root.querySelector('nav a[href="/log"]')).toBeNull();
  });

  it('is chosen in the role, and never given to a token to manage', () => {
    expect(groupPermissions().find(({ subject }) => subject === 'history')?.permissions).toEqual(['history.view', 'history.manage']);
    expect(TOKEN_PERMISSIONS.api).toContain('history.view');
    expect(TOKEN_PERMISSIONS.api).not.toContain('history.manage');
  });
});

describe('the curves of a device', () => {
  const device = fakeDevice('box', { name: 'Box' });
  const seen = async () => {
    looking.find(({ element }) => element.classList.contains('body'))!.tell(true);
    await vi.advanceTimersByTimeAsync(50);
  };

  it('ask for nothing before they are on screen, then for what fits', async () => {
    const { series, points, root, all } = await mount({ view: DeviceHistory, props: { device } });
    expect(series).not.toHaveBeenCalled();
    await seen();
    expect(series).toHaveBeenCalledExactlyOnceWith('box');
    const [asked] = points.mock.calls[0]!;
    expect(asked).toMatchObject({ device: 'box', source: 'capability', key: 'power', points: 300 });
    expect(Date.parse(asked.to) - Date.parse(asked.from)).toBe(86_400_000);
    for (const text of ['Lowest', '10%', 'Highest', '30%', 'Last value', '25%']) expect(root.textContent.replaceAll(/\s+%/g, '%')).toContain(text);
    expect(all('path.line')[0]!.getAttribute('d')).toMatch(/^M/);
  });

  it('tell the value from the keyboard, and that there is none', async () => {
    const { all } = await mount({ view: DeviceHistory, props: { device } });
    await seen();
    const slider = all('[role=slider]')[0]!;
    const key = async (name: string) => {
      slider.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
      await flushPromises();
      return slider.getAttribute('aria-valuetext')?.replaceAll(/\s+%/g, '%');
    };
    expect(await key('Home')).toContain('No value');
    await key('End');
    for (let count = 0; count < 5; count += 1) await key('PageDown');
    let text = '';
    for (let count = 0; count < 12 && !text.includes('20%'); count += 1) text = (await key('ArrowLeft')) ?? '';
    expect(text).toContain('20%, 10% to 30%');
    expect(await key('Escape')).toBe('25%');
  });

  it('change with the period, and go on only while someone looks', async () => {
    const { points, button, press } = await mount({ view: DeviceHistory, props: { device } });
    await seen();
    await press(button('1\u00A0h')[0] ?? button('1 h')[0]);
    const { from, to } = points.mock.lastCall![0];
    expect(Date.parse(to) - Date.parse(from)).toBe(3_600_000);
    points.mockClear();
    await vi.advanceTimersByTimeAsync(130_000);
    expect(points.mock.calls.length).toBeGreaterThan(0);
    looking.find(({ element }) => element.classList.contains('body'))!.tell(false);
    await flushPromises();
    points.mockClear();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(points).not.toHaveBeenCalled();
  });

  it('say when there is none', async () => {
    const { series, points, root } = await mount({ view: DeviceHistory, props: { device } });
    series.mockResolvedValue([]);
    await seen();
    expect(root.textContent).toContain('Nothing recorded');
    expect(points).not.toHaveBeenCalled();
  });

  it('are only on the page of who may read them', async () => {
    const { button } = await mount({ view: DeviceView, props: { id: 'box' }, permissions: ['devices.view'] });
    await vi.dynamicImportSettled();
    expect(button('Log of this device')).toEqual([]);
    app!.unmount();
    document.body.replaceChildren();
    removeFakes();
    installFakes();
    const reader = await mount({ view: DeviceView, props: { id: 'box' } });
    await vi.dynamicImportSettled();
    await flushPromises();
    expect(reader.button('Log of this device')[0]?.getAttribute('href')).toBe('/log?device=box');
  });
});

describe('the last runs of an automation', () => {
  it('say when, by whom, how it ended and how long it took', async () => {
    const run = { automationId: 'evening', automationName: 'Evening', deviceId: null, capability: null };
    const lines = [
      fakeLine(50, { ...run, kind: 'automation_started', run: 'c' }),
      fakeLine(40, { ...run, kind: 'automation_ended', run: 'b', by: null, outcome: 'failed', code: 'active_too_long' }),
      fakeLine(20, { ...run, kind: 'automation_started', run: 'b' }),
      fakeLine(10, { ...run, kind: 'automation_ended', run: 'a', by: null, outcome: 'completed' }),
    ];
    const isRunning = ref(true);
    const view = { render: () => h(AutomationRuns, { id: 'evening', isRunning: isRunning.value, startedAt: null }) };
    const { all, read, button } = await mount({ view, lines, next: 10 });
    expect(read).toHaveBeenCalledExactlyOnceWith({ automation: 'evening', kind: ['automation_started', 'automation_ended'], limit: 12 });
    const said = all('.runs li').map((row) => row.textContent);
    expect(said).toHaveLength(2);
    expect(said[0]).toContain('Running');
    expect(said[1]).toMatch(/Failed.*20.*Ange/);
    expect(button('Log of this automation')[0]?.getAttribute('href')).toBe('/log?automation=evening');
    isRunning.value = false;
    await flushPromises();
    expect(read).toHaveBeenCalledTimes(2);
    expect(all('.runs li')[0]!.textContent).toContain('End not recorded');
  });
});

describe('the settings of the log', () => {
  const MANAGER: Permission[] = ['system.view', 'devices.view', 'history.view', 'history.manage'];
  const ACTIONS = 'Actions for the log and the history';

  it('are not there without the right, and only read without that of changing them', async () => {
    const { settings, root } = await mount({ view: SystemView, permissions: ['system.view'] });
    expect(settings).not.toHaveBeenCalled();
    expect(root.textContent).not.toContain('Log and history');
    app!.unmount();
    document.body.replaceChildren();
    removeFakes();
    installFakes();
    const reader = await mount({ view: SystemView, permissions: ['system.view', 'history.view'] });
    expect(reader.root.textContent).toContain('Log and history');
    expect(reader.root.textContent).toContain('30 days');
    expect(reader.all('.v-switch')).toEqual([]);
    expect(reader.labelled(ACTIONS)).toBeUndefined();
  });

  it('are changed at once, without a question', async () => {
    const { all, updateSettings } = await mount({ view: SystemView, permissions: MANAGER });
    all('.v-switch input')[0]!.click();
    await flushPromises();
    expect(updateSettings).toHaveBeenCalledExactlyOnceWith({ recording: false });
    expect(all('.v-dialog')).toEqual([]);
  });

  async function openErase(title: string) {
    const mounted = await mount({ view: SystemView, permissions: MANAGER, lines: [fakeLine(1, { deviceId: 'gone', deviceName: 'Old one' })] });
    await mounted.press(mounted.labelled(ACTIONS));
    await mounted.press(mounted.all('.v-list-item').find((item) => item.textContent.trim() === title));
    const confirm = () => mounted.all('.v-dialog button').find((found) => found.textContent.trim() === 'Erase') as HTMLButtonElement;
    return { ...mounted, confirm, dialog: () => mounted.all('.v-dialog').at(-1)!.textContent };
  }

  it('erase everything only once confirmed, then say what went', async () => {
    const { erase, press, confirm, dialog, root } = await openErase('Erase everything');
    expect(dialog()).toContain('Erase the whole log and the whole history?');
    expect(erase).not.toHaveBeenCalled();
    await press(confirm());
    expect(erase).toHaveBeenCalledExactlyOnceWith({ everything: true });
    expect(root.textContent).toContain('Erased: 1,200 lines, 1 point');
  });

  it('erase before a date that must be chosen, and is named', async () => {
    const { erase, press, confirm, dialog, all } = await openErase('Erase before a date');
    expect(confirm().disabled).toBe(true);
    const input = all('.v-dialog input')[0] as HTMLInputElement;
    input.value = '2025-12-24T10:00';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushPromises();
    expect(dialog()).toMatch(/before .*24.*2025.*\?/);
    await press(confirm());
    expect(erase).toHaveBeenCalledExactlyOnceWith({ before: new Date('2025-12-24T10:00').toISOString() });
  });

  it('erase what is about one device, one that was removed too', async () => {
    const { erase, press, confirm, dialog, all } = await openErase('Erase what is about a device');
    expect(confirm().disabled).toBe(true);
    all('.v-dialog .v-field')[0]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    await press(all('.v-select__content .v-list-item').find((item) => item.textContent.trim() === 'Old one (removed)'));
    expect(dialog()).toContain('Erase the log and the history of Old one (removed)?');
    await press(confirm());
    expect(erase).toHaveBeenCalledExactlyOnceWith({ device: 'gone' });
  });
});
