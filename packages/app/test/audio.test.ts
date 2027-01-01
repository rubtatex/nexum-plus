import type { AudioClient, Device, Permission, Scalar } from '@nexumplus/core/api-types';
import { createPinia, getActivePinia, setActivePinia } from 'pinia';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, type App, type Component } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { VApp } from 'vuetify/components';
import { ApiError } from '../src/api/client.ts';
import { describeBrowser } from '../src/audio/browser.ts';
import AccountMenu from '../src/components/AccountMenu.vue';
import BrowserSound from '../src/components/audio/BrowserSound.vue';
import SoundNotice from '../src/components/audio/SoundNotice.vue';
import DeviceNotes from '../src/components/device/DeviceNotes.vue';
import DeviceSettings from '../src/components/device/DeviceSettings.vue';
import type { DevicePanel } from '../src/composables/device-panel.ts';
import { applyLanguage, i18n } from '../src/plugins/i18n.ts';
import { installVuetify } from '../src/plugins/vuetify.ts';
import { useAudioStore } from '../src/stores/audio.ts';
import { useIntegrationsStore } from '../src/stores/integrations.ts';
import { useSoundStore } from '../src/stores/sound.ts';
import AudioView from '../src/views/settings/AudioView.vue';
import SetupView from '../src/views/SetupView.vue';
import { FakeSocket } from './fake-socket.ts';
import { flushPromises } from './flush.ts';
import { fakeDevice, fakeIdentity, installFakes, removeFakes, sentId, signIn } from './live-setup.ts';

const KEY = 'nexum.sound.1';
const RATE = 16_000;

/** Stands for the sound of the browser: time only goes on when the test says so. */
class FakeContext extends EventTarget {
  static last: FakeContext | undefined;
  static needsClick = false;
  state = FakeContext.needsClick ? 'suspended' : 'running';
  currentTime = 0;
  destination = {};
  readonly parts: { samples: Float32Array; at: number; isStopped: boolean; end: () => void }[] = [];

  constructor() {
    super();
    FakeContext.last = this;
  }

  async resume(): Promise<void> {
    if (FakeContext.needsClick) return new Promise(() => {});
    this.change('running');
  }

  change(state: string): void {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }

  createBuffer(_channels: number, length: number) {
    const samples = new Float32Array(length);
    return { samples, getChannelData: () => samples };
  }

  createBufferSource() {
    const source = Object.assign(new EventTarget(), {
      buffer: undefined as { samples: Float32Array } | undefined,
      connect: () => {},
      start: (at: number) => {
        this.parts.push(Object.assign(part, { samples: source.buffer!.samples, at }));
      },
      stop: () => {
        part.isStopped = true;
        source.dispatchEvent(new Event('ended'));
      },
    });
    const part = { samples: new Float32Array(0), at: 0, isStopped: false, end: () => void source.dispatchEvent(new Event('ended')) };
    return source;
  }
}

/** The WAV of the server, whose end the test decides. */
function fakeStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (given) => void (controller = given) });
  const header = new Uint8Array(44);
  new DataView(header.buffer).setUint16(22, 1, true);
  new DataView(header.buffer).setUint32(24, RATE, true);
  controller.enqueue(header.slice(0, 30));
  controller.enqueue(header.slice(30));
  return {
    body,
    push: (seconds: number) => controller.enqueue(new Uint8Array(new Int16Array(seconds * RATE).fill(0x4000).buffer)),
    end: () => controller.close(),
    fail: () => controller.error(new TypeError('lost')),
  };
}

let app: App | undefined;
beforeAll(() => applyLanguage('en'));
beforeEach(() => {
  installFakes();
  localStorage.clear();
  FakeContext.last = undefined;
  FakeContext.needsClick = false;
  vi.stubGlobal('AudioContext', FakeContext);
});
afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  removeFakes();
});

function start(...permissions: Permission[]) {
  const session = signIn();
  session.accept(fakeIdentity(permissions));
  const sound = useSoundStore();
  FakeSocket.last.open();
  return { session, sound };
}

const settle = () => vi.advanceTimersByTimeAsync(1);
const said = (type: string) => FakeSocket.last.sent.filter((message) => message.type === type);
const lastSaid = (type: string) => said(type).at(-1);

/** Turned on, as the server then answers. */
async function turnOn(sound: ReturnType<typeof useSoundStore>, name?: string) {
  sound.set(true);
  await settle();
  const { client, name: given } = lastSaid('audio_on') as { client: string; name: string };
  FakeSocket.last.receive({ id: sentId('audio_on'), type: 'result', ok: true, audio: { client, name: name ?? given } });
  await settle();
  return client;
}

describe('the sound of this browser', () => {
  it('is off at first, then announced with an id of its own and a name', async () => {
    const { sound } = start();
    await settle();
    expect(sound.isOn).toBe(false);
    expect(said('audio_on')).toEqual([]);
    const client = await turnOn(sound, 'Bedroom');
    expect(client).toMatch(/^[0-9a-f]{32}$/);
    expect(lastSaid('audio_on')).toMatchObject({ name: describeBrowser(), ready: true });
    expect(sound.name).toBe('Bedroom');
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ client, name: 'Bedroom', isOn: true });

    sound.set(false);
    await settle();
    expect(said('audio_off')).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ client, name: 'Bedroom', isOn: false });
  });

  it('is announced again after a reconnection, and by another page of this browser', async () => {
    localStorage.setItem(KEY, JSON.stringify({ client: 'c'.repeat(32), name: 'Desk', isOn: true }));
    const { sound } = start();
    await settle();
    expect(lastSaid('audio_on')).toMatchObject({ client: 'c'.repeat(32), name: 'Desk' });
    FakeSocket.last.drop(1006);
    await vi.advanceTimersByTimeAsync(1_000);
    FakeSocket.last.open();
    await settle();
    expect(lastSaid('audio_on')).toMatchObject({ client: 'c'.repeat(32) });
    expect(sound.isOn).toBe(true);
  });

  it('is that of the account: another one has its own', async () => {
    const { session, sound } = start();
    const client = await turnOn(sound);
    const { user } = fakeIdentity([]);
    session.accept(fakeIdentity([], { user: { ...user, id: '2' } }));
    expect([sound.isOn, sound.client]).toEqual([false, undefined]);
    session.accept(fakeIdentity([]));
    expect([sound.isOn, sound.client]).toEqual([true, client]);
  });

  it('follows another tab', async () => {
    const { sound } = start();
    localStorage.setItem(KEY, JSON.stringify({ client: 'd'.repeat(32), name: 'Desk', isOn: true }));
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
    await settle();
    expect(sound.name).toBe('Desk');
    expect(lastSaid('audio_on')).toMatchObject({ client: 'd'.repeat(32) });
  });

  it('takes another id when its own is that of another account, and stays off when the server refuses', async () => {
    const { sound } = start();
    sound.set(true);
    await settle();
    const { client } = lastSaid('audio_on')!;
    const refuse = (code: string) => FakeSocket.last.receive({ id: sentId('audio_on'), type: 'result', ok: false, error: { code, message: code } });
    refuse('audio_client_taken');
    await settle();
    expect(lastSaid('audio_on')!.client).not.toBe(client);
    refuse('too_many_audio_clients');
    await settle();
    expect(sound.isOn).toBe(false);
    expect(sound.error?.code).toBe('too_many_audio_clients');
  });

  it('follows its new name, and turns off when it is forgotten', async () => {
    const { sound } = start();
    const client = await turnOn(sound);
    FakeSocket.last.receive({ type: 'audio_client', client, name: 'Hall' });
    expect(sound.name).toBe('Hall');
    FakeSocket.last.receive({ type: 'audio_off' });
    await settle();
    expect([sound.isOn, sound.client]).toEqual([false, undefined]);
    expect(await turnOn(sound)).not.toBe(client);
  });

  it('is named by its system', () => {
    const agent = (rest: string) => `Mozilla/5.0 (${rest}`;
    expect(describeBrowser(agent('Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0 Safari/537.36 Edg/140.0'))).toBe('Edge, Windows');
    expect(describeBrowser(agent('Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36'))).toBe('Chrome, Android');
    expect(describeBrowser(agent('iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1'))).toBe('Safari, iPhone');
    expect(describeBrowser('')).toBe('Browser');
  });
});

describe('two tabs of this browser', () => {
  /** With its own stores and connection. The storage is shared, but the test decides when a tab hears of a change. */
  function openTab() {
    setActivePinia(createPinia());
    const listened = vi.spyOn(globalThis, 'addEventListener');
    const { sound } = start();
    const onStorage = listened.mock.calls.findLast(([type]) => type === 'storage')![1] as (event: StorageEvent) => void;
    listened.mockRestore();
    const socket = FakeSocket.last;
    const announced = () => socket.sent.filter(({ type }) => type === 'audio_on');
    const answer = (result: { ok: true } | { ok: false; code: string }) => {
      const { id, client, name } = announced().at(-1) as { id: number; client: string; name: string };
      if (result.ok) socket.receive({ id, type: 'result', ok: true, audio: { client, name } });
      else socket.receive({ id, type: 'result', ok: false, error: { code: result.code, message: result.code } });
    };
    return { sound, socket, onStorage, answer, ids: () => announced().map(({ client }) => client) };
  }
  type Tab = ReturnType<typeof openTab>;

  /** Returns what was written meanwhile. */
  async function during(act: () => void): Promise<string[]> {
    const write = vi.spyOn(localStorage, 'setItem');
    act();
    await settle();
    const values = write.mock.calls.map(([, value]) => value);
    write.mockRestore();
    return values;
  }

  /** Tabs may be in different processes: the other one sees each write in turn, and acts on it before the next. */
  async function hear(tab: Tab, values: string[]): Promise<void> {
    for (const value of values) {
      localStorage.setItem(KEY, value);
      tab.onStorage(new StorageEvent('storage', { key: KEY }));
      await settle();
    }
  }

  const kept = () => JSON.parse(localStorage.getItem(KEY)!) as { client?: string; isOn: boolean };

  async function openBoth() {
    localStorage.setItem(KEY, JSON.stringify({ client: 'c'.repeat(32), name: 'Desk', isOn: true }));
    const tabs = [openTab(), openTab()] as const;
    await settle();
    return tabs;
  }

  it('are announced with one id, whichever turns sound on', async () => {
    const [first, second] = [openTab(), openTab()];
    const values = await during(() => first.sound.set(true));
    await hear(second, values);
    const { client } = kept();
    expect(client).toMatch(/^[0-9a-f]{32}$/);
    expect(new Set([...first.ids(), ...second.ids()])).toEqual(new Set([client]));
    expect(second.ids()).not.toEqual([]);
    expect(values.map((value) => (JSON.parse(value) as { client?: string }).client)).toEqual(values.map(() => client));
  });

  it('take the same other id when theirs is refused, whether the refusal or the change comes first', async () => {
    for (const isRefusedFirst of [true, false]) {
      const [first, second] = await openBoth();
      const refuse = (tab: Tab) => tab.answer({ ok: false, code: 'audio_client_taken' });
      const values = await during(() => refuse(first));
      const { client } = kept();
      expect(client).not.toBe('c'.repeat(32));
      if (isRefusedFirst) {
        refuse(second);
        await settle();
        await hear(second, values);
      } else {
        const { id } = second.socket.sent.findLast(({ type }) => type === 'audio_on') as { id: number };
        await hear(second, values);
        second.socket.receive({ id, type: 'result', ok: false, error: { code: 'audio_client_taken', message: 'Taken' } });
        await settle();
      }
      expect([first.ids().at(-1), second.ids().at(-1), kept().client]).toEqual([client, client, client]);
      expect(new Set(second.ids())).toEqual(new Set(['c'.repeat(32), client]));
      expect(second.sound.isOn).toBe(true);
    }
  });

  it('go on with the new id when one learns late that the old one was forgotten', async () => {
    const [first, second] = await openBoth();
    for (const tab of [first, second]) tab.answer({ ok: true });
    await settle();
    first.socket.receive({ type: 'audio_off' });
    await settle();
    expect(kept()).toMatchObject({ isOn: false });
    await during(() => first.sound.set(true));
    const { client } = kept();
    expect(client).not.toBe('c'.repeat(32));
    second.socket.receive({ type: 'audio_off' });
    await settle();
    expect(second.ids().at(-1)).toBe(client);
    expect(kept()).toMatchObject({ client, isOn: true });
  });
});

describe('a sound for this browser', () => {
  async function play() {
    const stream = fakeStream();
    const fetched = vi.fn<(url: string, options: { signal: AbortSignal }) => Promise<Response>>().mockResolvedValue(new Response(stream.body));
    vi.stubGlobal('fetch', fetched);
    const { sound } = start();
    await turnOn(sound);
    FakeSocket.last.receive({ type: 'audio_play', stream: 's1', url: '/api/v1/audio/streams/s1' });
    await settle();
    return { stream, sound, fetched, context: FakeContext.last!, reports: () => said('audio_report').map(({ state, reason }) => [state, reason].filter(Boolean).join(' ')) };
  }

  it('starts before it is complete, without a hole, and ends when it was heard', async () => {
    const { stream, fetched, context, reports } = await play();
    expect(fetched.mock.calls[0]![0]).toBe('/api/v1/audio/streams/s1');
    expect(reports()).toEqual([]);
    stream.push(0.2);
    await settle();
    expect(reports()).toEqual(['started']);
    stream.push(0.3);
    stream.push(0.1);
    stream.end();
    await settle();
    expect(context.parts.map(({ samples }) => samples.length / RATE)).toEqual([0.2, 0.3, 0.1]);
    expect(context.parts[0]!.samples[0]).toBe(0.5);
    const [first, second, third] = context.parts.map(({ at }) => at);
    expect([second! - first!, third! - second!].map((gap) => gap.toFixed(3))).toEqual(['0.200', '0.300']);
    expect(reports()).toEqual(['started']);
    for (const { end } of context.parts) end();
    await settle();
    expect(reports()).toEqual(['started', 'ended']);
  });

  it('is cut at once when asked, or when sound is turned off, and nothing is told', async () => {
    const { stream, sound, fetched, context, reports } = await play();
    stream.push(1);
    await settle();
    FakeSocket.last.receive({ type: 'audio_stop', stream: 's1' });
    await settle();
    expect(context.parts.map(({ isStopped }) => isStopped)).toEqual([true]);
    expect(fetched.mock.calls[0]![1].signal.aborted).toBe(true);
    expect(reports()).toEqual(['started']);

    const next = fakeStream();
    fetched.mockResolvedValue(new Response(next.body));
    FakeSocket.last.receive({ type: 'audio_play', stream: 's2', url: '/s2' });
    next.push(1);
    await settle();
    sound.set(false);
    await settle();
    expect(context.parts.every(({ isStopped }) => isStopped)).toBe(true);
  });

  it('gives way to the next one, and says nothing more', async () => {
    const { stream, fetched, context, reports } = await play();
    stream.push(1);
    await settle();
    const next = fakeStream();
    fetched.mockResolvedValue(new Response(next.body));
    FakeSocket.last.receive({ type: 'audio_stop', stream: 's1' });
    FakeSocket.last.receive({ type: 'audio_play', stream: 's2', url: '/s2' });
    next.push(1);
    await settle();
    expect(context.parts.map(({ isStopped }) => isStopped)).toEqual([true, false]);
    expect(said('audio_report').map(({ stream: of, state }) => [of, state])).toEqual([['s1', 'started'], ['s2', 'started']]);
    expect(reports()).toEqual(['started', 'started']);
  });

  it('is told as failed when it cannot be read, and as blocked when the browser waits for a click', async () => {
    const { stream, fetched, context, reports } = await play();
    stream.fail();
    await settle();
    fetched.mockResolvedValue(new Response(null, { status: 404 }));
    FakeSocket.last.receive({ type: 'audio_play', stream: 's2', url: '/s2' });
    await settle();
    expect(reports()).toEqual(['failed failed', 'failed failed']);

    FakeContext.needsClick = true;
    context.change('suspended');
    await settle();
    expect(lastSaid('audio_on')).toMatchObject({ ready: false });
    FakeSocket.last.receive({ type: 'audio_play', stream: 's3', url: '/s3' });
    await vi.advanceTimersByTimeAsync(400);
    expect(reports().at(-1)).toBe('failed blocked');
  });
});

/** The interface around one component. */
async function mount(view: Component, props: Record<string, unknown> = {}) {
  vi.stubGlobal('visualViewport', new EventTarget());
  app = createApp({ render: () => h(VApp, () => h(view, props)) });
  app.use(getActivePinia()!).use(i18n);
  installVuetify(app);
  app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: '/', name: 'home', component: AccountMenu }, { path: '/account', name: 'account', component: AccountMenu }] }));
  app.mount(document.body.appendChild(document.createElement('div')));
  await flushPromises();
}
const button = (text: string) => [...document.querySelectorAll<HTMLElement>('button, .v-list-item')].find((found) => found.textContent.trim().startsWith(text))!;
const boxes = () => [...document.querySelectorAll<HTMLElement>('label.item')].map((item) => ({ text: item.textContent.trim(), box: item.querySelector('input')! }));

const TOPIC: Record<string, Scalar> = {
  'server:default.kind': 'server',
  'server:default.name': 'Default output',
  'server:default.available': true,
  'server:default.integration': null,
  'client:abc.kind': 'client',
  'client:abc.name': 'Phone',
  'client:abc.available': false,
  'client:abc.integration': null,
  'integration:e1:speaker.kind': 'integration',
  'integration:e1:speaker.name': 'Virtual speaker',
  'integration:e1:speaker.available': true,
  'integration:e1:speaker.integration': 'virtual',
  'default.server:default': true,
  defaultChosen: false,
};
const publish = (changes: Record<string, Scalar> = {}) => FakeSocket.last.receive({ type: 'snapshot', topic: 'audio', state: { ...TOPIC, ...changes } });
const PHONE: AudioClient = { id: 'abc', output: 'client:abc', name: 'Phone', account: { id: '1', name: 'A' }, connected: false, lastSeenAt: '2026-01-01T12:00:00.000Z' };

describe('the switch of the account menu', () => {
  it('turns sound on, and stays in view', async () => {
    start();
    await mount({ render: () => h(AccountMenu, null, { default: ({ props }: { props: object }) => h('button', props, 'Menu') }) });
    button('Menu').click();
    await vi.advanceTimersByTimeAsync(300);
    const item = () => document.querySelector<HTMLElement>('[role="menuitemcheckbox"]')!;
    expect(item().getAttribute('aria-checked')).toBe('false');
    item().click();
    await settle();
    expect(item().getAttribute('aria-checked')).toBe('true');
    expect(said('audio_on')).not.toEqual([]);
  });
});

describe('the notice', () => {
  it('says that the browser refuses, until a click', async () => {
    FakeContext.needsClick = true;
    localStorage.setItem(KEY, JSON.stringify({ client: 'c'.repeat(32), name: 'Desk', isOn: true }));
    start();
    await mount(SoundNotice);
    expect(document.body.textContent).not.toContain('Sound blocked');
    await vi.advanceTimersByTimeAsync(400);
    expect(document.body.textContent).toContain('Sound blocked by the browser');
    expect(lastSaid('audio_on')).toMatchObject({ ready: false });
    FakeContext.needsClick = false;
    button('Allow').click();
    await vi.advanceTimersByTimeAsync(400);
    expect(useSoundStore().isBlocked).toBe(false);
    expect(lastSaid('audio_on')).toMatchObject({ ready: true });
  });
});

describe('the name of this browser', () => {
  it('is changed on the server once it knows this browser, and only here before', async () => {
    const { session, sound } = start();
    const rename = vi.spyOn(session.api.audio, 'renameClient').mockResolvedValue(PHONE);
    await mount(BrowserSound);
    const submit = async (name: string) => {
      const field = document.querySelector<HTMLInputElement>('input[type="text"]')!;
      field.value = name;
      field.dispatchEvent(new Event('input'));
      await flushPromises();
      document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await flushPromises();
    };
    await submit('Desk');
    expect(sound.name).toBe('Desk');
    expect(rename).not.toHaveBeenCalled();
    const client = await turnOn(sound);
    await submit('Hall');
    expect(rename).toHaveBeenCalledWith(client, { name: 'Hall' });
    rename.mockRejectedValue(new ApiError(404, 'unknown_audio_client', 'No'));
    await submit('Attic');
    expect(sound.name).toBe('Attic');
  });
});

/** What the server says of these devices, in answer to the subscriptions. */
async function publishDevices(session: ReturnType<typeof start>['session'], devices: Device[], configurable: readonly string[]) {
  vi.spyOn(session.api.devices, 'list').mockResolvedValue(devices);
  const state = Object.fromEntries(devices.flatMap(({ id, name }) => [[`${id}.name`, name], [`${id}.available`, true]]));
  FakeSocket.last.receive({ type: 'snapshot', topic: 'devices', state });
  FakeSocket.last.receive({ type: 'snapshot', topic: 'access', state: Object.fromEntries(devices.map(({ id }) => [`${id}.configure`, configurable.includes(id)])) });
  await flushPromises();
}

describe('the audio page', () => {
  async function open(changes?: Record<string, Scalar>, permissions: Permission[] = ['devices.view', 'system.manage']) {
    const { session } = start(...permissions);
    useAudioStore();
    const { audio } = session.api;
    const spies = {
      read: vi.spyOn(audio, 'read').mockResolvedValue({ outputs: [], default: { targets: [], chosen: false } }),
      clients: vi.spyOn(audio, 'clients').mockResolvedValue([PHONE]),
      setDefault: vi.spyOn(audio, 'setDefault').mockResolvedValue({ outputs: [], default: { targets: [], chosen: true } }),
      forget: vi.spyOn(audio, 'forgetClient').mockResolvedValue(),
      test: vi.spyOn(audio, 'test').mockResolvedValue({ failures: [] }),
      setAudio: vi.spyOn(session.api.devices, 'setAudio'),
    };
    publish(changes);
    await mount(AudioView);
    return { ...spies, session };
  }

  it('lists the outputs by kind with their state', async () => {
    const { read, clients } = await open();
    expect(read).toHaveBeenCalledOnce();
    const cards = [...document.querySelectorAll('.v-card')].map((card) => card.textContent);
    expect(cards[1]).toMatch(/^Server.*Default output of the server.*Available/);
    expect(cards[2]).toMatch(/^Browsers and apps.*Phone.*A, last seen .*Unavailable/);
    expect(cards[3]).toMatch(/^Integrations.*Virtual speaker.*Available/);
    expect(cards[0]).toContain('Automatic: Default output of the server');
    expect(boxes()).toEqual([]);
    const { length } = clients.mock.calls;
    publish({ 'client:abc.available': true });
    await flushPromises();
    expect(clients).toHaveBeenCalledTimes(length + 1);
  });

  it('changes the default, which keeps at least one output', async () => {
    const { setDefault } = await open({ defaultChosen: true });
    expect(boxes().map(({ text, box }) => [text, box.checked, box.disabled])).toEqual([
      ['All connected browsers and apps', false, false],
      ['Default output of the server', true, true],
      ['Phone, unavailable', false, false],
      ['Virtual speaker', false, false],
    ]);
    boxes()[2]!.box.click();
    await flushPromises();
    expect(setDefault).toHaveBeenCalledWith({ targets: ['server:default', 'client:abc'] });
  });

  it('plays a test sound, and says where it was not heard', async () => {
    const { test } = await open();
    test.mockResolvedValue({ failures: [{ output: 'server:default', reason: 'failed' }] });
    button('Play a test sound').click();
    await flushPromises();
    expect(test).toHaveBeenCalledWith({ targets: null });
    expect(document.body.textContent).toContain('Default output of the server: sound not played.');
    test.mockRejectedValue(new ApiError(409, 'general_stop_active', 'Stopped'));
    button('Play a test sound').click();
    await flushPromises();
    expect(document.body.textContent).not.toContain('sound not played');
    expect(document.querySelector('.v-alert')?.textContent).toBe(i18n.global.t('errors.general_stop_active'));
  });

  const VOICE = fakeDevice('voice', { name: 'Voice', audio: { targets: null } });
  const BOX = fakeDevice('box', { name: 'Beeping box', audio: { targets: ['server:default', 'integration:e1:speaker'] } });
  const titles = () => [...document.querySelectorAll('.card-title')].map((title) => title.textContent);

  it('chooses where each device that makes sound is heard', async () => {
    const { session, setAudio } = await open();
    expect(titles()).toEqual(['By default', 'Server', 'Browsers and apps', 'Integrations']);
    await publishDevices(session, [VOICE, fakeDevice('silent', { name: 'Silent' }), BOX], ['voice', 'box']);
    expect(titles()).toEqual(['By default', 'Devices', 'Server', 'Browsers and apps', 'Integrations']);
    expect([...document.querySelectorAll('.v-card')[1]!.querySelectorAll('.label')].map((label) => label.textContent)).toEqual(['Voice', 'Beeping box']);
    setAudio.mockResolvedValue({ ...BOX, audio: { targets: ['server:default'] } });
    boxes().find(({ text }) => text === 'Virtual speaker')!.box.click();
    await flushPromises();
    expect(setAudio).toHaveBeenCalledWith('box', { targets: ['server:default'] });
    expect(boxes().map(({ box }) => box.checked)).toEqual([false, true, false, false]);
  });

  it('is for whoever configures devices too, without what belongs to the server', async () => {
    const { session, clients } = await open({}, ['devices.view', 'devices.configure']);
    await publishDevices(session, [VOICE, BOX], ['voice']);
    expect(titles()).toEqual(['Devices', 'Server', 'Browsers and apps', 'Integrations']);
    expect(clients).not.toHaveBeenCalled();
    expect(document.querySelector('[aria-label="Actions for Phone"]')).toBeNull();
    expect(button('Play a test sound')).toBeUndefined();
    // Not one of those it may configure.
    expect(boxes().every(({ box }) => box.disabled)).toBe(true);
    expect([...document.querySelectorAll('.v-select')].map((select) => select.classList.contains('v-input--disabled'))).toEqual([false, true]);
  });

  it('forgets a browser once confirmed', async () => {
    const { forget } = await open();
    document.querySelector<HTMLElement>('[aria-label="Actions for Phone"]')!.click();
    await vi.advanceTimersByTimeAsync(300);
    button('Forget').click();
    await vi.advanceTimersByTimeAsync(300);
    expect(document.body.textContent).toContain('Forget Phone?');
    expect(forget).not.toHaveBeenCalled();
    document.querySelector<HTMLElement>('.v-dialog .bg-danger')!.click();
    await flushPromises();
    expect(forget).toHaveBeenCalledWith('abc');
  });
});

describe('the step of the guided setup', () => {
  async function open(changes?: Record<string, Scalar>) {
    const { session, sound } = start('devices.view', 'system.manage', 'users.manage', 'integrations.manage');
    useAudioStore();
    const { api } = session;
    const setup = { finished: false, sound: 'pending', settings: 'pending', integrations: 'pending' } as const;
    vi.spyOn(api.setup, 'read').mockResolvedValue(setup);
    vi.spyOn(api.users, 'list').mockResolvedValue([{ ...fakeIdentity([]).user, manageable: true }]);
    vi.spyOn(api.settings, 'read').mockResolvedValue({ name: 'Nexum+' });
    vi.spyOn(useIntegrationsStore(), 'load').mockResolvedValue();
    const state = { outputs: [], default: { targets: [], chosen: true } };
    vi.spyOn(api.audio, 'read').mockResolvedValue(state);
    const spies = {
      update: vi.spyOn(api.setup, 'update').mockResolvedValue({ ...setup, sound: 'done' }),
      setDefault: vi.spyOn(api.audio, 'setDefault').mockResolvedValue(state),
      test: vi.spyOn(api.audio, 'test').mockResolvedValue({ failures: [] }),
    };
    publish(changes);
    await mount(SetupView);
    return { ...spies, sound };
  }
  const browserBox = () => boxes().find(({ text }) => text === 'This browser')!.box;

  it('goes on without a choice', async () => {
    const { update, setDefault, sound } = await open();
    expect(document.body.textContent).toContain('Step 3 of 5');
    expect(document.body.textContent).toContain('Automatic: Default output of the server');
    button('Continue').click();
    await flushPromises();
    expect(update).toHaveBeenCalledWith({ sound: 'done' });
    expect(document.body.textContent).toContain('Step 4 of 5');
    expect(setDefault).not.toHaveBeenCalled();
    expect(sound.isOn).toBe(false);
  });

  it('turns the sound of this browser on when it is chosen, then plays there', async () => {
    const { setDefault, sound } = await open({ defaultChosen: true });
    expect(boxes().map(({ text }) => text)).toEqual(['All connected browsers and apps', 'This browser', 'Default output of the server', 'Phone, unavailable', 'Virtual speaker']);
    expect(browserBox().checked).toBe(false);
    browserBox().click();
    await settle();
    expect(sound.isOn).toBe(true);
    expect(browserBox().checked).toBe(true);
    // Not before the server knows it.
    expect(setDefault).not.toHaveBeenCalled();
    const { client, name } = lastSaid('audio_on') as { client: string; name: string };
    FakeSocket.last.receive({ id: sentId('audio_on'), type: 'result', ok: true, audio: { client, name } });
    const own = { [`client:${client}.kind`]: 'client', [`client:${client}.name`]: name, [`client:${client}.available`]: true, [`client:${client}.integration`]: null };
    publish({ defaultChosen: true, ...own });
    await flushPromises();
    expect(setDefault).toHaveBeenCalledExactlyOnceWith({ targets: ['server:default', `client:${client}`] });
    publish({ defaultChosen: true, ...own, [`default.client:${client}`]: true });
    await flushPromises();
    expect(browserBox().checked).toBe(true);
    // Under its own name only once.
    expect(boxes()).toHaveLength(5);
  });

  it('leaves this browser out when the server refuses it', async () => {
    const { setDefault, sound } = await open({ defaultChosen: true });
    browserBox().click();
    await settle();
    FakeSocket.last.receive({ id: sentId('audio_on'), type: 'result', ok: false, error: { code: 'too_many_audio_clients', message: 'No' } });
    await flushPromises();
    expect([sound.isOn, browserBox().checked, browserBox().disabled]).toEqual([false, false, false]);
    expect(setDefault).not.toHaveBeenCalled();
    expect(document.querySelector('.v-snackbar__content')?.textContent).toContain(i18n.global.t('errors.too_many_audio_clients'));
  });

  it('plays a test sound', async () => {
    const { test } = await open();
    button('Play a test sound').click();
    await flushPromises();
    expect(test).toHaveBeenCalledWith({ targets: null });
  });
});

describe('a device that makes sound', () => {
  async function open(targets: string[] | null) {
    const { session } = start('devices.view', 'devices.configure');
    useAudioStore();
    publish();
    const device = fakeDevice('voice', { audio: { targets } });
    const setAudio = vi.spyOn(session.api.devices, 'setAudio').mockResolvedValue(device);
    await mount(DeviceSettings, { device, state: {} });
    return setAudio;
  }

  it('is heard like the others until outputs are chosen for it', async () => {
    await open(null);
    expect(document.body.textContent).toContain('By default: Default output of the server');
    expect(boxes()).toEqual([]);
  });

  it('is heard on those that are ticked', async () => {
    const setAudio = await open(['client:abc', 'integration:e1:speaker']);
    expect(boxes().map(({ box }) => box.checked)).toEqual([false, false, true, true]);
    boxes()[2]!.box.click();
    await flushPromises();
    expect(setAudio).toHaveBeenCalledWith('voice', { targets: ['integration:e1:speaker'] });
  });

  it('tells where its last sound was not heard', async () => {
    start('devices.view');
    useAudioStore();
    publish();
    const state = { 'sound.client:abc': 'blocked', 'sound.server:default': 'playing', 'sound.clients': 'unavailable' };
    await mount(DeviceNotes, { panel: { name: 'Voice', state, playing: [] } as unknown as DevicePanel });
    expect(document.querySelector('.v-alert')!.textContent).toContain('Phone: blocked by the browser. All connected browsers and apps: unavailable.');
    expect(document.body.textContent).not.toContain('Default output');
  });

  it('has nothing to choose when it makes none', async () => {
    start('devices.view');
    await mount(DeviceSettings, { device: fakeDevice('box'), state: {} });
    expect(document.body.textContent).not.toContain('Audio outputs');
  });
});
