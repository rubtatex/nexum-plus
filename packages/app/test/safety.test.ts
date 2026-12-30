import type { Capability, Safety } from '@nexumplus/core/api-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/client.ts';
import { useSafetyStore } from '../src/stores/safety.ts';
import { useSessionStore } from '../src/stores/session.ts';
import { FakeSocket } from './fake-socket.ts';
import { flushPromises } from './flush.ts';
import { fakeDevice, installFakes, removeFakes, sentId, signIn } from './live-setup.ts';

beforeEach(installFakes);
afterEach(removeFakes);

const STOPPED: Safety = { active: true, stoppedAt: '2026-12-28T10:00:00.000Z', stoppedBy: null, devices: [] };
const IDLE = { active: false, stoppedAt: null, stoppedById: null, stoppedByName: null };

function start({ connected = true } = {}) {
  const session = signIn('devices.view', 'safety.stop');
  vi.spyOn(session.api.devices, 'list').mockResolvedValue([]);
  const http = vi.spyOn(session.api.safety, 'stop').mockResolvedValue(STOPPED);
  const safety = useSafetyStore();
  if (connected) {
    FakeSocket.last.open();
    FakeSocket.last.receive({ type: 'snapshot', topic: 'safety', state: IDLE });
  }
  return { safety, http };
}
const patch = (changes: Record<string, string | boolean | null>, removed: string[] = []) =>
  FakeSocket.last.receive({ type: 'patch', topic: 'safety', changes, removed });

describe('safety store', () => {
  it('shows a stop made elsewhere, what needs attention first', () => {
    const { safety } = start();
    FakeSocket.last.receive({ type: 'snapshot', topic: 'devices', state: { 'a.name': 'Box A', 'b.name': 'Box B' } });
    expect(safety.active).toBe(false);
    patch({
      active: true,
      stoppedAt: STOPPED.stoppedAt!,
      stoppedByName: 'Ana',
      'device.a': 'confirmed',
      'device.b': 'not_sent',
      'device.c': 'pending',
      'device.d': 'unconfirmed',
      // Removed since.
      'device.e': 'confirmed',
    });
    expect(safety).toMatchObject({ active: true, stoppedBy: 'Ana', stoppedAt: STOPPED.stoppedAt, pending: true });
    expect(safety.outcomes.map(({ id }) => id)).toEqual(['b', 'd', 'c', 'a']);
    // The name when it is known, the id otherwise.
    expect(safety.outcomes.map(({ name }) => name)).toEqual(['Box B', 'd', 'c', 'Box A']);

    patch({ active: false }, ['device.a', 'device.b', 'device.c', 'device.d']);
    expect(safety.active).toBe(false);
    expect(safety.outcomes).toEqual([]);
  });

  it('names the locks left as they are, and says when nobody knows', async () => {
    const { safety } = start();
    const lock = { key: 'lock', name: 'Lock', kind: 'toggle', role: 'lock', sensitivity: 'critical', safeValue: false };
    const box = fakeDevice('a', { capabilities: [lock as Capability] });
    vi.mocked(useSessionStore().api.devices.list).mockResolvedValue([box]);
    FakeSocket.last.receive({ type: 'snapshot', topic: 'devices', state: { 'a.name': 'Box A' } });
    await flushPromises();
    patch({ active: true, 'device.a': 'confirmed', 'kept.a.lock': true });
    const mayDrive = (refusal: string | null) =>
      FakeSocket.last.receive({ type: 'snapshot', topic: 'access', state: { 'a.lock.refusal': refusal } });
    expect(safety.kept[0]?.mayOpen).toBe(false);
    mayDrive('sensitivity_too_high');
    expect(safety.kept[0]?.mayOpen).toBe(false);
    mayDrive(null);
    expect(safety.kept).toEqual([
      {
        id: 'a.lock',
        device: 'a',
        capability: 'lock',
        name: 'Box A',
        lock: 'Lock',
        isKnown: true,
        openValue: false,
        mayOpen: true,
      },
    ]);
    const opening = safety.open(safety.kept[0]!);
    expect(FakeSocket.last.sent.at(-1)).toMatchObject({ type: 'command', device: 'a', capability: 'lock', value: false });
    const refused = expect(opening).rejects.toMatchObject({ code: 'device_unavailable' });
    const error = { code: 'device_unavailable', message: '' };
    FakeSocket.last.receive({ id: sentId('command'), type: 'result', ok: false, error });
    await refused;
    patch({ 'kept.a.lock': null });
    expect(safety.kept).toMatchObject([{ isKnown: false }]);
    patch({ active: false }, ['device.a', 'kept.a.lock']);
    expect(safety.kept).toEqual([]);
  });

  it('can stop unless it is known that there is no device', () => {
    const { safety } = start();
    expect(safety.canStop).toBe(true);
    FakeSocket.last.receive({ type: 'snapshot', topic: 'devices', state: {} });
    expect(safety.canStop).toBe(false);
    FakeSocket.last.receive({ type: 'patch', topic: 'devices', changes: { 'b.name': 'B' }, removed: [] });
    expect(safety.canStop).toBe(true);
  });

  it('stops over the WebSocket alone when it answers, or shows the stop under way', async () => {
    const { safety, http } = start();
    const first = safety.stop();
    FakeSocket.last.receive({ id: sentId('stop'), type: 'result', ok: true, safety: STOPPED });
    await first;

    const slow = safety.stop();
    patch({ active: true, 'device.a': 'pending' });
    await vi.advanceTimersByTimeAsync(1_000);
    await slow;
    expect(http).not.toHaveBeenCalled();
  });

  it('stops over HTTP without a WebSocket, or when it stays silent', async () => {
    const { safety, http } = start({ connected: false });
    await safety.stop();
    expect(http).toHaveBeenCalledOnce();

    FakeSocket.last.open();
    const silent = safety.stop();
    await vi.advanceTimersByTimeAsync(1_000);
    await silent;
    expect(http).toHaveBeenCalledTimes(2);
    expect(safety.stopError).toBeUndefined();
  });

  it('tells that a stop did not leave, until the next one', async () => {
    const { safety, http } = start({ connected: false });
    http.mockRejectedValueOnce(new ApiError(0, 'unreachable', ''));
    await safety.stop();
    expect(safety.stopError?.code).toBe('unreachable');
    await safety.stop();
    await flushPromises();
    expect(safety.stopError).toBeUndefined();
  });
});
