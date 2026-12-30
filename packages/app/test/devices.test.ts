import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import { useDevice, useDevicesStore } from '../src/stores/devices.ts';
import { FakeSocket } from './fake-socket.ts';
import { flushPromises } from './flush.ts';
import { fakeDevice, installFakes, removeFakes, signIn } from './live-setup.ts';

beforeEach(installFakes);
afterEach(removeFakes);

const summary = (id: string, available = true) => ({
  [`${id}.name`]: id.toUpperCase(),
  [`${id}.available`]: available,
  [`${id}.active`]: false,
});

function start() {
  const session = signIn('devices.view');
  const list = vi.spyOn(session.api.devices, 'list').mockResolvedValue([fakeDevice('box')]);
  const read = vi.spyOn(session.api.devices, 'read');
  const store = useDevicesStore();
  FakeSocket.last.open();
  FakeSocket.last.receive({ type: 'snapshot', topic: 'devices', state: summary('box') });
  return { session, store, list, read };
}

describe('devices store', () => {
  it('describes the devices the topic names, and reads them again when one is added', async () => {
    const { store, list } = start();
    await flushPromises();
    expect(store.summaries?.get('box')).toEqual({ id: 'box', name: 'BOX', available: true, active: false });
    expect(store.list.map(({ id }) => id)).toEqual(['box']);

    FakeSocket.last.receive({ type: 'patch', topic: 'devices', changes: { 'box.active': true }, removed: [] });
    await flushPromises();
    expect(list).toHaveBeenCalledOnce();

    list.mockResolvedValue([fakeDevice('box'), fakeDevice('toy')]);
    FakeSocket.last.receive({ type: 'patch', topic: 'devices', changes: summary('toy', false), removed: [] });
    await flushPromises();
    expect(list).toHaveBeenCalledTimes(2);
    expect(store.list.map(({ id }) => id)).toEqual(['box', 'toy']);
  });

  it('drops a removed device at once', async () => {
    const { store } = start();
    await flushPromises();
    const removed = Object.keys(summary('box'));
    FakeSocket.last.receive({ type: 'patch', topic: 'devices', changes: {}, removed });
    expect(store.list).toEqual([]);
    expect(store.summaries?.size).toBe(0);
  });

  it('reads a description again when its revision changes, and only then', async () => {
    const { store, read } = start();
    await flushPromises();
    const changed = fakeDevice('box', { revision: 2, name: 'Changed' });
    read.mockResolvedValue(changed);
    const scope = effectScope();
    const { state, description } = scope.run(() => useDevice('box'))!;
    FakeSocket.last.receive({ type: 'snapshot', topic: 'device/box', state: { revision: 1, name: 'box' } });
    await flushPromises();
    expect(read).not.toHaveBeenCalled();

    FakeSocket.last.receive({ type: 'patch', topic: 'device/box', changes: { revision: 2 }, removed: [] });
    await flushPromises();
    expect(read).toHaveBeenCalledOnce();
    expect(description.value).toEqual(changed);
    expect(state.value?.revision).toBe(2);
    expect(store.list).toHaveLength(1);
    scope.stop();
  });

  it('reads everything again after a reconnection, since revisions start again with the server', async () => {
    const { list } = start();
    await flushPromises();
    FakeSocket.last.drop(1001);
    await vi.advanceTimersByTimeAsync(1_000);
    FakeSocket.last.open();
    await flushPromises();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('asks for nothing without the right to see devices', () => {
    signIn('system.view');
    useDevicesStore();
    FakeSocket.last.open();
    expect(FakeSocket.last.sent).toEqual([]);
  });
});
