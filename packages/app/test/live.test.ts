import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import { useLiveStore, useTopic, useTopics } from '../src/stores/live.ts';
import { useSessionStore } from '../src/stores/session.ts';
import { FakeSocket } from './fake-socket.ts';
import { fakeIdentity, installFakes, removeFakes } from './live-setup.ts';

const TOPIC = 'system/health';

beforeEach(installFakes);
afterEach(removeFakes);

function signIn() {
  const session = useSessionStore();
  session.status = 'signed-in';
  return { session, live: useLiveStore() };
}

describe('live store', () => {
  it('applies a snapshot, then patches and removals', () => {
    const { live } = signIn();
    const scope = effectScope();
    const values = scope.run(() => useTopic(TOPIC))!;
    FakeSocket.last.open();
    expect(FakeSocket.last.sent).toEqual([{ id: 1, type: 'subscribe', topic: TOPIC }]);
    expect(values.value).toBeUndefined();

    FakeSocket.last.receive({ type: 'snapshot', topic: TOPIC, state: { a: 1, b: 2, c: null } });
    FakeSocket.last.receive({ type: 'patch', topic: TOPIC, changes: { a: 5, d: 'new' }, removed: ['b'] });
    expect(values.value).toEqual({ a: 5, c: null, d: 'new' });

    scope.stop();
    expect(FakeSocket.last.sent.at(-1)).toMatchObject({ type: 'unsubscribe', topic: TOPIC });
    expect(live.topics.has(TOPIC)).toBe(false);
    // Already on its way when unsubscribing.
    FakeSocket.last.receive({ type: 'patch', topic: TOPIC, changes: { a: 6 }, removed: [] });
    expect(live.topics.has(TOPIC)).toBe(false);
  });

  it('shares one subscription between several users of a topic', () => {
    const { live } = signIn();
    FakeSocket.last.open();
    const stopFirst = live.subscribe(TOPIC);
    const stopSecond = live.subscribe(TOPIC);
    stopFirst();
    expect(FakeSocket.last.sent.map(({ type }) => type)).toEqual(['subscribe']);
    stopSecond();
    expect(FakeSocket.last.sent.map(({ type }) => type)).toEqual(['subscribe', 'unsubscribe']);
  });

  it('reconnects, subscribes again and replaces the old values', () => {
    const { live } = signIn();
    live.subscribe(TOPIC);
    FakeSocket.last.open();
    FakeSocket.last.receive({ type: 'snapshot', topic: TOPIC, state: { a: 1, gone: 1 } });

    FakeSocket.last.drop(1006);
    expect(live.connected).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.last.open();
    expect(live.connected).toBe(true);
    expect(FakeSocket.last.sent).toMatchObject([{ type: 'subscribe', topic: TOPIC }]);
    FakeSocket.last.receive({ type: 'snapshot', topic: TOPIC, state: { a: 2 } });
    expect(live.topics.get(TOPIC)).toEqual({ a: 2 });
  });

  it('gives up a connection that stops answering', () => {
    signIn();
    FakeSocket.last.open();
    vi.advanceTimersByTime(20_000);
    expect(FakeSocket.last.sent).toMatchObject([{ type: 'ping' }]);
    FakeSocket.last.receive({ type: 'result', ok: true });
    vi.advanceTimersByTime(40_000);
    expect(FakeSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('answers each request with its own result, whatever the order', async () => {
    const { live } = signIn();
    FakeSocket.last.open();
    const stop = live.request({ type: 'stop' });
    const command = live.request({ type: 'command', device: 'box', capability: 'light', value: true });
    const [stopId, commandId] = FakeSocket.last.sent.map(({ id }) => Number(id));
    expect(FakeSocket.last.sent[1]).toMatchObject({ type: 'command', device: 'box', capability: 'light', value: true });

    const refused = expect(command).rejects.toMatchObject({ code: 'general_stop_active', message: 'Stopped' });
    FakeSocket.last.receive({
      id: commandId!,
      type: 'result',
      ok: false,
      error: { code: 'general_stop_active', message: 'Stopped' },
    });
    await refused;
    const safety = { active: true, stoppedAt: null, stoppedBy: null, devices: [] };
    FakeSocket.last.receive({ id: stopId!, type: 'result', ok: true, safety });
    expect(await stop).toMatchObject({ safety });
  });

  it('fails requests that can no longer be answered', async () => {
    const { live } = signIn();
    await expect(live.request({ type: 'release' })).rejects.toMatchObject({ code: 'unreachable' });
    FakeSocket.last.open();
    const lost = expect(live.request({ type: 'release' })).rejects.toMatchObject({ code: 'unreachable' });
    FakeSocket.last.drop(1006);
    await lost;
  });

  it('forgets a topic closed by the server, without disturbing a later subscription', () => {
    const { live } = signIn();
    FakeSocket.last.open();
    const leaveFirst = live.subscribe('device/box');
    FakeSocket.last.receive({ type: 'snapshot', topic: 'device/box', state: { name: 'Box' } });
    FakeSocket.last.receive({ type: 'closed', topic: 'device/box' });
    expect(live.topics.has('device/box')).toBe(false);

    // The device is back, for another component, before the first one is gone.
    live.subscribe('device/box');
    leaveFirst();
    expect(FakeSocket.last.sent.map(({ type }) => type)).toEqual(['subscribe', 'subscribe']);
    FakeSocket.last.receive({ type: 'snapshot', topic: 'device/box', state: { name: 'Box' } });
    expect(live.topics.has('device/box')).toBe(true);
  });

  it('drops the values of a topic that no longer exists after a reconnection', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { live } = signIn();
    live.subscribe('device/box');
    FakeSocket.last.open();
    FakeSocket.last.receive({ type: 'snapshot', topic: 'device/box', state: { name: 'Box' } });
    FakeSocket.last.drop(1006);
    vi.advanceTimersByTime(1_000);
    FakeSocket.last.open();
    const id = Number(FakeSocket.last.sent[0]?.id);
    FakeSocket.last.receive({ id, type: 'result', ok: false, error: { code: 'unknown_topic', message: '' } });
    expect(live.topics.has('device/box')).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('checks the session when the server ends it, instead of retrying blindly', async () => {
    const { session } = signIn();
    const refresh = vi.spyOn(session.api.onboarding, 'status').mockResolvedValue({ needed: false, networkName: { state: 'off', host: null } });
    vi.spyOn(session.api.auth, 'me').mockResolvedValue(fakeIdentity(['system.view']));
    FakeSocket.last.open();
    FakeSocket.last.drop(4401);
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledOnce();
    expect(session.can('system.view')).toBe(true);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('disconnects on sign-out', () => {
    const { session, live } = signIn();
    FakeSocket.last.open();
    session.status = 'signed-out';
    expect(live.connected).toBe(false);
    expect(FakeSocket.last.readyState).toBe(WebSocket.CLOSING);
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });
});

describe('several topics', () => {
  it('stay followed from one owner to the next, and end with the last', async () => {
    const { live } = signIn();
    FakeSocket.last.open();
    const wanted = ref(['device/a', 'device/b']);
    const page = effectScope();
    page.run(() => useTopics(() => wanted.value));
    FakeSocket.last.receive({ type: 'snapshot', topic: 'device/a', state: { name: 'A' } });
    const card = effectScope();
    card.run(() => useTopic('device/a'));
    card.stop();
    expect(live.topics.get('device/a')).toEqual({ name: 'A' });
    wanted.value = ['device/a', 'device/c'];
    await nextTick();
    const sent = (type: string) => FakeSocket.last.sent.filter((message) => message.type === type).map(({ topic }) => topic);
    expect(sent('subscribe')).toEqual(['device/a', 'device/b', 'device/c']);
    expect(sent('unsubscribe')).toEqual(['device/b']);
    page.stop();
    expect(live.topics.get('device/a')).toBeUndefined();
  });
});
