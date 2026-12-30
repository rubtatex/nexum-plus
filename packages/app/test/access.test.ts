import type { Capability } from '@nexumplus/core/api-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api/client.ts';
import { commonRefusal, type CapabilityAccess } from '../src/devices/access.ts';
import { useDevicesStore } from '../src/stores/devices.ts';
import { useLiveStore } from '../src/stores/live.ts';
import { useSessionStore } from '../src/stores/session.ts';
import { FakeSocket } from './fake-socket.ts';
import { flushPromises } from './flush.ts';
import { fakeDevice, fakeIdentity, installFakes, removeFakes } from './live-setup.ts';

beforeEach(installFakes);
afterEach(removeFakes);

const topicsAsked = () =>
  FakeSocket.last.sent.filter(({ type }) => type === 'subscribe').map(({ topic }) => String(topic));

function start(...changes: Parameters<typeof fakeIdentity>) {
  const session = useSessionStore();
  vi.spyOn(session.api.devices, 'list').mockResolvedValue([fakeDevice('box')]);
  session.accept(fakeIdentity(...changes));
  const devices = useDevicesStore();
  FakeSocket.last.open();
  return { session, devices, live: useLiveStore() };
}

describe('the rights of the caller', () => {
  it('follow what the server says, without asking again', () => {
    const { session } = start(['devices.view', 'devices.control']);
    const restrictions = { devices: ['box'], maxSensitivity: 'low' as const, ceilings: [] };
    const role = { id: 'r2', name: 'Guest' };
    const expiresAt = '2100-01-01T00:00:00.000Z';
    FakeSocket.last.receive({
      type: 'identity',
      identity: fakeIdentity(['devices.view'], { role, restrictions, expiresAt }),
    });
    expect(session).toMatchObject({ status: 'signed-in', role, restrictions, expiresAt });
    expect(session.can('devices.view')).toBe(true);
    expect(session.can('devices.control')).toBe(false);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('bring devices back when they may be seen again', async () => {
    const { devices, live } = start(['devices.view']);
    expect(topicsAsked()).toEqual(['devices', 'access']);
    const appear = () =>
      FakeSocket.last.receive({ type: 'snapshot', topic: 'devices', state: { 'box.name': 'Box' } });
    appear();
    await flushPromises();
    expect(devices.list).toHaveLength(1);

    for (const topic of topicsAsked()) FakeSocket.last.receive({ type: 'closed', topic });
    FakeSocket.last.receive({ type: 'identity', identity: fakeIdentity([]) });
    await flushPromises();
    expect(devices.list).toEqual([]);
    expect(live.topics.size).toBe(0);

    FakeSocket.last.receive({ type: 'identity', identity: fakeIdentity(['devices.view']) });
    expect(topicsAsked()).toEqual(['devices', 'access', 'devices', 'access']);
    appear();
    await flushPromises();
    expect(devices.list).toHaveLength(1);
  });

  it('over a device come from the topic alone, and change with it', () => {
    const { devices } = start(['devices.view', 'devices.control', 'devices.configure']);
    // Holding the permissions says nothing yet about this device.
    expect(devices.isConfigurable('box')).toBe(false);
    expect(devices.accessTo('box', 'level')).toBeUndefined();

    FakeSocket.last.receive({
      type: 'snapshot',
      topic: 'access',
      state: { 'box.configure': true, 'box.level.refusal': null, 'box.level.max': 30, 'box.level.maxFrom': 'account' },
    });
    expect(devices.isConfigurable('box')).toBe(true);
    expect(devices.accessTo('box', 'level')).toEqual({ refusal: null, max: 30, maxFrom: 'account' });

    const changes = { 'box.configure': false, 'box.level.refusal': 'device_not_allowed' };
    FakeSocket.last.receive({ type: 'patch', topic: 'access', changes, removed: [] });
    expect(devices.isConfigurable('box')).toBe(false);
    expect(devices.accessTo('box', 'level')?.refusal).toBe('device_not_allowed');
  });

  it('are said once for a device refused as a whole', () => {
    const capabilities = ['a', 'b'].map((key) => ({ key }) as Capability);
    const refusals = (a: CapabilityAccess['refusal'], b: CapabilityAccess['refusal']) =>
      commonRefusal(capabilities, (key) => ({ refusal: key === 'a' ? a : b, max: null, maxFrom: null }));
    expect(refusals('forbidden', 'forbidden')).toBe('forbidden');
    expect(refusals('sensitivity_too_high', null)).toBeUndefined();
    expect(refusals(null, null)).toBeUndefined();
    expect(commonRefusal(capabilities, () => undefined)).toBeUndefined();
    expect(commonRefusal([], () => undefined)).toBeUndefined();
  });
});

describe('the end of a session', () => {
  /** The client of the API reports what `/auth/me` answers. */
  async function endWith(session: ReturnType<typeof useSessionStore>, code: string): Promise<void> {
    const answer = JSON.stringify({ error: { code, message: '' } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/onboarding') ? new Response('{"needed":false}') : new Response(answer, { status: 401 }),
      ),
    );
    FakeSocket.last.drop(4401);
    await flushPromises();
    expect(session.status).toBe('signed-out');
  }

  it('says that the account expired, even when the server only knows that the session is gone', async () => {
    vi.setSystemTime('2026-12-28T12:00:00.000Z');
    const { session } = start([], { expiresAt: '2026-12-28T12:01:00.000Z' });
    vi.setSystemTime('2026-12-28T12:01:00.000Z');
    await endWith(session, 'unauthenticated');
    expect(session.endedBy).toBe('account_expired');
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('takes the word of the server, and does not call an earlier end an expiry', async () => {
    vi.setSystemTime('2026-12-28T12:00:00.000Z');
    const { session } = start([], { expiresAt: '2026-12-29T12:00:00.000Z' });
    await endWith(session, 'unauthenticated');
    expect(session.endedBy).toBe('unauthenticated');
    session.accept(fakeIdentity([]));
    expect(session.endedBy).toBeUndefined();
    await endWith(session, 'account_expired');
    expect(session.endedBy).toBe('account_expired');
  });

  it('gives no reason to someone who was not signed in, or who signed out', async () => {
    const session = useSessionStore();
    vi.spyOn(session.api.auth, 'logout').mockResolvedValue();
    const answer = '{"error":{"code":"unauthenticated","message":""}}';
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url.endsWith('/onboarding') ? new Response('{"needed":false}') : new Response(answer, { status: 401 }),
    ));
    await session.refresh();
    expect(session).toMatchObject({ status: 'signed-out', endedBy: undefined });
    session.accept(fakeIdentity([]));
    await session.signOut();
    expect(session).toMatchObject({ status: 'signed-out', endedBy: undefined });
  });

  it('is not mistaken for a server that does not answer', async () => {
    const session = useSessionStore();
    vi.spyOn(session.api.onboarding, 'status').mockRejectedValue(new ApiError(0, 'unreachable', ''));
    await session.refresh();
    expect(session.status).toBe('unreachable');
  });
});
