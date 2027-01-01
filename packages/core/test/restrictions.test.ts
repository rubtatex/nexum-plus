import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Capability } from '@nexumplus/sdk';
import { describe, expect, it, vi } from 'vitest';
import type { Permission } from '../src/access/permissions.ts';
import type { AcceptedCommand } from '../src/devices/commands.ts';
import { FakeBox, LEVEL, startWithBoxes } from './fake-integration.ts';
import { browser, connect, PASSWORD, withToken, type Message } from './helpers.ts';

const LOCK: Capability = {
  key: 'lock',
  name: 'Lock',
  kind: 'toggle',
  role: 'lock',
  sensitivity: 'critical',
  safeValue: false,
  limits: { maxActiveMs: null },
  linkLoss: 'keeps',
  isStopOptional: true,
};
const VIBRATION: Capability & { kind: 'level' } = { ...LEVEL, key: 'vibration', sensitivity: 'low' };
const STROKE: Capability & { kind: 'position' } = {
  ...LEVEL,
  key: 'stroke',
  kind: 'position',
  sensitivity: 'low',
  duration: { min: 20, max: 60_000, default: 50 },
};
const CAPABILITIES: Capability[] = [LEVEL, VIBRATION, STROKE, LOCK];
const GUEST: Permission[] = ['devices.view', 'devices.control', 'safety.stop'];
const HOLD = { points: [{ atMs: 0, value: 60 }], durationMs: 60_000, loop: true };
const ceiling = (max: number, capability = 'vibration', device = 'a') => ({ device, capability, max });

/** Boxes `a` and `b`, a listening server, and a guest restricted as asked, by account and by token. */
async function start(own: object = {}, { capabilities = CAPABILITIES, permissions = GUEST } = {}) {
  const boxes = ['a', 'b'].map((key) => new FakeBox({ key, name: key, capabilities }));
  const [a, b] = boxes as [FakeBox, FakeBox];
  // Mandatory with an adjustable capability.
  if (capabilities.some(({ isAdjustable }) => isAdjustable)) for (const box of boxes) box.stop = async () => 'confirmed';
  const started = await startWithBoxes(boxes);
  const { server, send: admin } = started;
  for (const box of boxes) {
    box.handle.setAvailable({ capabilities: { level: 0, vibration: 0, stroke: 0, lock: false } });
    box.sent.length = 0;
  }
  await server.app.listen({ host: '127.0.0.1', port: 0 });
  const accepted: AcceptedCommand[] = [];
  server.commands.onAccepted((command) => accepted.push(command));
  const role = (await admin('POST', '/roles', { name: 'Guest', permissions })).body.id as string;
  const user = (await admin('POST', '/users', { username: 'guest', role, password: PASSWORD, ...own })).body;
  const { cookie } = await browser(server)('POST', '/auth/login', { username: 'guest', password: PASSWORD });
  const guest = browser(server, cookie);
  const createToken = async (more: object = {}, as = guest) => {
    const { body, status } = await as('POST', '/auth/tokens', { kind: 'api', name: 'Token', permissions, ...more });
    expect(status, JSON.stringify(body)).toBe(201);
    return { id: body.accessToken.id as string, secret: body.token as string, send: withToken(server, body.token) };
  };
  /** Over the WebSocket. `ask` skips what is not the answer. */
  const live = async (who: { cookie?: string; token?: string } = { cookie: cookie! }) => {
    // Given to a page of the server itself.
    const client = await connect(server, who.cookie ? { cookie: who.cookie } : {});
    let last = 0;
    const until = async (isWanted: (message: Message) => boolean) => {
      for (;;) {
        const message = await client.next();
        if (isWanted(message)) return message;
      }
    };
    const ask = (message: object) => {
      const id = (last += 1);
      client.send({ id, ...message });
      return until((answer) => answer.id === id);
    };
    if (who.token) expect(await ask({ type: 'auth', token: who.token })).toMatchObject({ ok: true });
    return { ...client, ask, until };
  };
  return { ...started, a, b, admin, role, accepted, createToken, guest, live, guestId: user.id as string, cookie: cookie! };
}

type Started = Awaited<ReturnType<typeof start>>;
type Send = Started['guest'] | Awaited<ReturnType<Started['createToken']>>['send'];

/** The code each way of driving this is answered with, or 'ok'. */
async function tryEveryWay(send: Send, socket: Awaited<ReturnType<Started['live']>>, device: string, capability: string) {
  const values = capability === 'lock' ? { value: true } : { value: 1 };
  const pattern = { points: [{ atMs: 0, value: 1 }], durationMs: 60_000 };
  const code = ({ body }: { body?: { error?: { code: string } } }) => body?.error?.code ?? 'ok';
  const liveCode = (message: Message) => (message.error as { code: string } | undefined)?.code ?? 'ok';
  const results = [
    code(await send('POST', `/devices/${device}/commands`, { capability, ...values })),
    liveCode(await socket.ask({ type: 'command', device, capability, ...values })),
  ];
  if (capability !== 'lock') {
    results.push(
      code(await send('POST', `/devices/${device}/patterns`, { capability, pattern })),
      liveCode(await socket.ask({ type: 'pattern', device, capability, pattern })),
      code(await send('DELETE', `/devices/${device}/patterns/${capability}`)),
      liveCode(await socket.ask({ type: 'end_pattern', device, capability })),
    );
  }
  return [...new Set(results)];
}

describe('An account or a token', () => {
  it.each(['account', 'token'] as const)('drives only what its restrictions allow, by every way in (%s)', async (by) => {
    const own = { restrictions: { devices: ['a'], maxSensitivity: 'low' } };
    const started = await start(by === 'account' ? own : {});
    const token = by === 'token' ? await started.createToken(own) : undefined;
    const send = token?.send ?? started.guest;
    const socket = await started.live(token ? { token: token.secret } : { cookie: started.cookie });
    const attempt = (device: string, capability: string) => tryEveryWay(send, socket, device, capability);
    expect(await attempt('b', 'vibration')).toEqual(['device_not_allowed']);
    expect(await attempt('b', 'level')).toEqual(['device_not_allowed']);
    expect(await attempt('b', 'lock')).toEqual(['device_not_allowed']);
    expect(await attempt('a', 'level')).toEqual(['sensitivity_too_high']);
    expect(await attempt('a', 'lock')).toEqual(['sensitivity_too_high']);
    expect([...started.a.sent, ...started.b.sent]).toEqual([]);
    expect(started.accepted).toEqual([]);
    expect(await attempt('a', 'vibration')).toEqual(['ok']);
    expect(started.accepted.every(({ tokenId }) => tokenId === (token?.id ?? null))).toBe(true);
    // Not even someone else's pattern can be ended there.
    await started.admin('POST', '/devices/b/patterns', { capability: 'vibration', pattern: HOLD });
    expect(await attempt('b', 'vibration')).toEqual(['device_not_allowed']);
    expect(started.server.state.read('device/b')).toMatchObject({ 'pattern.vibration': 'loop' });
  });

  it('sees every device, with what it may do with each', async () => {
    const { guest, admin } = await start({ restrictions: { devices: ['a'], maxSensitivity: 'low', ceilings: [ceiling(20)] } });
    const { body } = await guest('GET', '/devices');
    type Access = { capabilities: { refusal: string | null }[] };
    const access = (device: string) =>
      (body as { id: string; access: Access }[]).find(({ id }) => id === device)!.access;
    expect(access('a')).toEqual({
      configure: false,
      capabilities: [
        { capability: 'level', refusal: 'sensitivity_too_high', max: 80, maxFrom: 'device' },
        { capability: 'vibration', refusal: null, max: 20, maxFrom: 'account' },
        { capability: 'stroke', refusal: null, max: 80, maxFrom: 'device' },
        { capability: 'lock', refusal: 'sensitivity_too_high', max: null, maxFrom: null },
      ],
    });
    expect(access('b').capabilities.map(({ refusal }) => refusal)).toEqual(Array(4).fill('device_not_allowed'));
    expect((await guest('GET', '/devices/b/state')).body).toMatchObject({ 'capability.level': 0 });
    // The limit of the device counts when it is the lower.
    await admin('PUT', '/devices/a/limits/vibration', { max: 10 });
    expect((await guest('GET', '/devices/a')).body.access.capabilities[1]).toMatchObject({ max: 10, maxFrom: 'device' });
    expect((await admin('GET', '/devices/b')).body.access).toMatchObject({ configure: true, capabilities: [{ refusal: null }, {}, {}, {}] });
  });

  it('is held to its own ceilings, the lowest of all, and says which one', async () => {
    const started = await start({ restrictions: { ceilings: [ceiling(40)] } });
    const { a, accepted, guest, createToken, admin } = started;
    const token = await createToken({ restrictions: { ceilings: [ceiling(20)] } });
    const drive = async (send: Send, value: number, device = 'a') =>
      (await send('POST', `/devices/${device}/commands`, { capability: 'vibration', value })).body as object;
    expect(await drive(guest, 70)).toMatchObject({ requested: 70, applied: 40, limited: true, limitedBy: 'account' });
    expect(await drive(token.send, 70)).toMatchObject({ applied: 20, limitedBy: 'token' });
    expect(await drive(guest, 30)).toMatchObject({ applied: 30, limited: false, limitedBy: null });
    expect(await drive(guest, 70, 'b')).toMatchObject({ applied: 70, limitedBy: null });
    expect(await drive(admin, 90)).toMatchObject({ applied: 80, limitedBy: 'device' });
    // It can always lower, and go to rest.
    expect(await drive(token.send, 60)).toMatchObject({ applied: 20 });
    expect(await drive(token.send, 0)).toMatchObject({ applied: 0, limited: false });
    await admin('PUT', '/devices/a/limits/vibration', { max: 10 });
    expect(await drive(token.send, 70)).toMatchObject({ applied: 10, limitedBy: 'device' });
    expect(a.sent.map(({ value }) => value)).toEqual([40, 20, 30, 80, 20, 0, 10]);
    expect(accepted.map(({ tokenId, limitedBy }) => [tokenId, limitedBy])).toEqual([
      [null, 'account'],
      [token.id, 'token'],
      [null, null],
      [null, null],
      [null, 'device'],
      [token.id, 'token'],
      [token.id, null],
      [token.id, 'device'],
    ]);
  });

  it('is held to them on both sides of a signed range, and can reach a safe value above them', async () => {
    const signed = { ...VIBRATION, min: -100, safeValue: 0 };
    const rested = { ...VIBRATION, key: 'rested', isAdjustable: true };
    const own = { restrictions: { ceilings: [ceiling(30), ceiling(10, 'rested')] } };
    const { guest, admin } = await start(own, { capabilities: [signed, rested] });
    const drive = async (capability: string, value: number) =>
      (await guest('POST', '/devices/a/commands', { capability, value })).body.applied as number;
    expect(await drive('vibration', -90)).toBe(-30);
    expect((await admin('PUT', '/devices/a/adjustments/rested', { safeValue: 25 })).status).toBe(200);
    expect(await drive('rested', 25)).toBe(25);
    expect(await drive('rested', 60)).toBe(25);
  });

  it('is held to them all along a pattern, its end and what goes along included', async () => {
    const speed: Capability = { ...VIBRATION, key: 'speed' };
    const fed = { ...VIBRATION, pattern: { stepMs: 20, pointsPerFrame: 1, with: ['speed'] } };
    const box = new FakeBox({ key: 'a', name: 'a', capabilities: [fed, speed] });
    const played: { value: number; with: Readonly<Record<string, number>> }[] = [];
    box.play = async ({ points }) => {
      played.push(...points.map((point) => ({ value: point.value, with: point.with })));
      return 'sent';
    };
    const { server, send } = await startWithBoxes([box]);
    box.handle.setAvailable({ capabilities: { vibration: 0, speed: 0 } });
    const { body } = await send('POST', '/auth/tokens', { kind: 'api', name: 'x', permissions: ['devices.control'], restrictions: { ceilings: [ceiling(20), ceiling(5, 'speed')] } });
    const points = [{ atMs: 0, value: 10, with: { speed: 50 } }, { atMs: 60, value: 70, with: { speed: 50 } }];
    const token = withToken(server, body.token);
    const result = await token('POST', '/devices/a/patterns', { capability: 'vibration', pattern: { points } });
    expect(result.body).toMatchObject({ limited: true, limitedBy: 'token' });
    await vi.waitFor(() => expect(server.state.read('device/a')).not.toHaveProperty(['pattern.vibration']));
    await sleep(100);
    expect(played.length).toBeGreaterThan(1);
    expect(Math.max(...played.map(({ value }) => value))).toBeLessThanOrEqual(20);
    expect(new Set(played.map((point) => point.with.speed))).toEqual(new Set([5]));
    for (const { value } of box.sent) expect(value).toBeLessThanOrEqual(20);
  });

  it('cannot use a pattern to reach something too sensitive', async () => {
    const speed: Capability = { ...VIBRATION, key: 'speed', sensitivity: 'high' };
    const fed = { ...VIBRATION, pattern: { stepMs: 20, pointsPerFrame: 1, with: ['speed'] } };
    const box = new FakeBox({ key: 'a', name: 'a', capabilities: [fed, speed] });
    box.play = async () => 'sent';
    const { server, send } = await startWithBoxes([box]);
    box.handle.setAvailable({ capabilities: { vibration: 0, speed: 0 } });
    const { body } = await send('POST', '/auth/tokens', { kind: 'api', name: 'x', permissions: ['devices.control'], restrictions: { maxSensitivity: 'low' } });
    const pattern = { points: [{ atMs: 0, value: 10, with: { speed: 50 } }], durationMs: 100 };
    const result = await withToken(server, body.token)('POST', '/devices/a/patterns', { capability: 'vibration', pattern });
    expect(result).toMatchObject({ status: 403, body: { error: { code: 'sensitivity_too_high' } } });
  });

  it('opens a lock left closed by a general stop only when it may drive it', async () => {
    const started = await start({ restrictions: { devices: ['a'] } });
    const { admin, a, b, guest, live, createToken } = started;
    for (const [id, box] of [['a', a], ['b', b]] as const) {
      await admin('PUT', `/devices/${id}/general-stop/lock`, { keep: true });
      box.handle.report({ capabilities: { lock: true } });
    }
    const token = await createToken({ restrictions: { maxSensitivity: 'high' } });
    await admin('POST', '/safety/stop');
    const open = { capability: 'lock', value: false };
    const socket = await live();
    expect((await guest('POST', '/devices/b/commands', open)).body.error.code).toBe('device_not_allowed');
    expect(await socket.ask({ type: 'command', device: 'b', ...open })).toMatchObject({ error: { code: 'device_not_allowed' } });
    expect((await token.send('POST', '/devices/a/commands', open)).body.error.code).toBe('sensitivity_too_high');
    expect(await socket.ask({ type: 'command', device: 'a', ...open })).toMatchObject({ ok: true });
  });

  it('stops everything whatever its restrictions, and releases only with the permission', async () => {
    const { a, b, guest, live, admin, role } = await start({ restrictions: { devices: [], maxSensitivity: 'none' } });
    for (const box of [a, b]) box.handle.report({ capabilities: { level: 50 } });
    expect((await guest('POST', '/safety/stop')).body.devices).toMatchObject([{ outcome: 'confirmed' }, { outcome: 'confirmed' }]);
    for (const box of [a, b]) expect(box.sent).toContainEqual({ capability: 'level', value: 0 });
    const socket = await live();
    expect((await guest('POST', '/safety/release')).body.error.code).toBe('forbidden');
    expect(await socket.ask({ type: 'release' })).toMatchObject({ error: { code: 'forbidden' } });
    await admin('PATCH', `/roles/${role}`, { permissions: [...GUEST, 'safety.release'] });
    expect(await socket.ask({ type: 'release' })).toMatchObject({ ok: true, safety: { active: false } });
    expect(await socket.ask({ type: 'stop' })).toMatchObject({ ok: true, safety: { active: true } });
  });

  it('cannot lift its restrictions by adjusting a capability', async () => {
    const adjustable = { ...VIBRATION, key: 'custom', isAdjustable: true } as Capability;
    const permissions: Permission[] = [...GUEST, 'devices.configure'];
    const own = { restrictions: { maxSensitivity: 'low', ceilings: [ceiling(20, 'custom')] } };
    const { guest, admin } = await start(own, { capabilities: [adjustable], permissions });
    const adjust = (send: Send, body: object) => send('PUT', '/devices/a/adjustments/custom', body);
    // A stop would send it.
    expect((await adjust(guest, { safeValue: 60 })).body.error.code).toBe('exceeds_own_rights');
    expect((await adjust(guest, { safeValue: 10 })).status).toBe(200);
    await adjust(admin, { sensitivity: 'critical' });
    for (const body of [{ sensitivity: 'low' }, {}, { safeValue: 10 }]) {
      expect((await adjust(guest, body)).body.error.code).toBe('sensitivity_too_high');
    }
    // Raising the limit for everyone does not raise its own.
    expect((await guest('PUT', '/devices/a/limits/custom', { max: 80 })).body.access.capabilities[0]).toMatchObject({ max: 20 });
  });
});

describe('What changes while someone is connected', () => {
  it('applies to the next command, and is told without being asked for', async () => {
    const { live, admin, guestId, role, server } = await start();
    const socket = await live();
    const command = { type: 'command', device: 'a', capability: 'vibration', value: 50 };
    expect(await socket.ask({ type: 'subscribe', topic: 'access' })).toMatchObject({ ok: true });
    const snapshot = await socket.next();
    expect(snapshot).toMatchObject({ type: 'snapshot', topic: 'access' });
    expect(snapshot.state).toMatchObject({
      'a.configure': false,
      'a.vibration.refusal': null,
      'a.vibration.max': 80,
      'a.vibration.maxFrom': 'device',
      'a.lock.max': null,
    });
    expect(await socket.ask(command)).toMatchObject({ command: { applied: 50 } });

    await admin('PATCH', `/users/${guestId}`, { restrictions: { ceilings: [ceiling(30)] } });
    socket.send({ id: 'next', ...command });
    expect(await socket.next()).toMatchObject({ type: 'identity', identity: { restrictions: { ceilings: [{ ...ceiling(30), dormant: false }] } } });
    const messages = [await socket.next(), await socket.next()];
    expect(messages).toContainEqual({
      type: 'patch',
      topic: 'access',
      changes: { 'a.vibration.max': 30, 'a.vibration.maxFrom': 'account' },
      removed: [],
    });
    expect(messages).toContainEqual(expect.objectContaining({ id: 'next', command: expect.objectContaining({ applied: 30 }) }));

    await admin('PATCH', `/users/${guestId}`, { restrictions: { devices: ['b'] } });
    expect(await socket.ask(command)).toMatchObject({ error: { code: 'device_not_allowed' } });
    // Losing a permission closes what needed it, and only that.
    expect(await socket.ask({ type: 'subscribe', topic: 'device/a' })).toMatchObject({ ok: true });
    expect(await socket.ask({ type: 'subscribe', topic: 'safety' })).toMatchObject({ ok: true });
    await admin('PATCH', `/roles/${role}`, { permissions: ['safety.stop'] });
    await socket.until(({ type, topic }) => type === 'closed' && topic === 'access');
    expect(await socket.next()).toEqual({ type: 'closed', topic: 'device/a' });
    expect(await socket.next()).toMatchObject({ type: 'identity', identity: { permissions: ['safety.stop'] } });
    expect(await socket.ask({ type: 'subscribe', topic: 'access' })).toMatchObject({ error: { code: 'forbidden' } });
    expect(server.state.read('safety')).toMatchObject({ active: false });
  });

  it('follows the devices too', async () => {
    const { live, admin, entry, a, guestId } = await start({ restrictions: { devices: ['a'] } });
    const socket = await live();
    await socket.ask({ type: 'subscribe', topic: 'access' });
    await socket.next();
    await admin('PUT', '/devices/a/limits/vibration', { max: 15 });
    expect(await socket.next()).toMatchObject({ topic: 'access', changes: { 'a.vibration.max': 15 } });
    // A capability that comes and goes takes its ceiling along, and the caller is told.
    await admin('PATCH', `/users/${guestId}`, { restrictions: { ceilings: [ceiling(12)] } });
    const isDormant = async () =>
      (await socket.until(({ type }) => type === 'identity')).identity as { restrictions: { ceilings: object[] } };
    expect((await isDormant()).restrictions.ceilings).toEqual([{ ...ceiling(12), dormant: false }]);
    a.handle.describe({ ...a.descriptor, capabilities: [LEVEL] });
    expect((await isDormant()).restrictions.ceilings).toEqual([{ ...ceiling(12), dormant: true }]);
    a.handle.describe(a.descriptor);
    expect((await isDormant()).restrictions.ceilings).toEqual([{ ...ceiling(12), dormant: false }]);
    await admin('DELETE', `/entries/${entry.id}`);
    const identity = await socket.until(({ type }) => type === 'identity');
    expect(identity).toMatchObject({ identity: { restrictions: { devices: [] } } });
    const patch = await socket.until(({ type }) => type === 'patch');
    expect(patch.removed).toContain('b.lock.refusal');
  });

  it('ends a pattern whose author may no longer play it, and leaves that of someone else', async () => {
    const { guest, admin, a, b, guestId, server, role, createToken } = await start();
    const play = async (send: Send, device: string, capability = 'vibration') =>
      expect((await send('POST', `/devices/${device}/patterns`, { capability, pattern: HOLD })).status).toBe(200);
    const isPlaying = (device: string, capability = 'vibration') =>
      server.state.read(`device/${device}`)?.[`pattern.${capability}`] === 'loop';
    const update = (changes: object) => admin('PATCH', `/users/${guestId}`, changes);

    await play(guest, 'a');
    await play(guest, 'b');
    await play(admin, 'a', 'level');
    await update({ displayName: 'Same rights' });
    expect([isPlaying('a'), isPlaying('b')]).toEqual([true, true]);
    await update({ restrictions: { devices: ['b'] } });
    expect([isPlaying('a'), isPlaying('b'), isPlaying('a', 'level')]).toEqual([false, true, true]);
    await vi.waitFor(() => expect(a.sent.at(-1)).toEqual({ capability: 'vibration', value: 0 }));

    await update({ restrictions: { devices: null, maxSensitivity: 'none' } });
    expect(isPlaying('b')).toBe(false);
    await vi.waitFor(() => expect(b.sent.at(-1)).toEqual({ capability: 'vibration', value: 0 }));

    await update({ restrictions: { maxSensitivity: null } });
    // Taken over by someone who may.
    await play(guest, 'b');
    await play(admin, 'b');
    await play(guest, 'a');
    await admin('PATCH', `/roles/${role}`, { permissions: ['devices.view'] });
    expect([isPlaying('a'), isPlaying('b')]).toEqual([false, true]);

    await admin('PATCH', `/roles/${role}`, { permissions: GUEST });
    const token = await createToken();
    await play(token.send, 'a');
    await admin('DELETE', `/users/${guestId}/tokens/${token.id}`);
    expect(isPlaying('a')).toBe(false);
    const other = await createToken();
    await play(other.send, 'a');
    await update({ disabled: true });
    expect(isPlaying('a')).toBe(false);
    expect(isPlaying('b')).toBe(true);
  });

  it('lowers a pattern to a new ceiling, a long move included', async () => {
    const { guest, admin, a, guestId } = await start();
    await guest('POST', '/devices/a/patterns', { capability: 'vibration', pattern: HOLD });
    const moves = { points: [{ atMs: 0, value: 0 }, { atMs: 50_000, value: 70 }], loop: true };
    await guest('POST', '/devices/a/patterns', { capability: 'stroke', pattern: moves });
    expect(a.sent.map(({ value }) => value)).toEqual([60, 70]);
    await admin('PATCH', `/users/${guestId}`, { restrictions: { ceilings: [ceiling(20), ceiling(30, 'stroke')] } });
    await vi.waitFor(() => expect(a.sent.map(({ value }) => value).slice(2).sort()).toEqual([20, 30]));
  });

  it('ends a rise too, and lowers where it goes', async () => {
    const slow = { ...VIBRATION, limits: { max: 80, maxRise: 40 } };
    const { guest, admin, a, guestId } = await start({}, { capabilities: [slow] });
    const drive = () => guest('POST', '/devices/a/commands', { capability: 'vibration', value: 80 });
    expect((await drive()).body).toMatchObject({ delivery: 'ramping' });
    await admin('PATCH', `/users/${guestId}`, { restrictions: { ceilings: [ceiling(10)] } });
    await sleep(600);
    expect(Math.max(...a.sent.map(({ value }) => Number(value)))).toBe(10);
    await admin('PATCH', `/users/${guestId}`, { restrictions: { ceilings: [] } });
    await drive();
    await admin('PATCH', `/users/${guestId}`, { restrictions: { devices: [] } });
    await vi.waitFor(() => expect(a.sent.at(-1)?.value).toBe(0));
    await sleep(300);
    expect(a.sent.at(-1)?.value).toBe(0);
  });

  it('ends a pattern when its capability becomes too sensitive for its author', async () => {
    const adjustable = { ...VIBRATION, isAdjustable: true };
    const boxes = ['a'].map((key) => new FakeBox({ key, name: key, capabilities: [adjustable] }));
    boxes[0]!.stop = async () => 'confirmed';
    const { server, send } = await startWithBoxes(boxes);
    boxes[0]!.handle.setAvailable({ capabilities: { vibration: 0 } });
    const { body } = await send('POST', '/auth/tokens', { kind: 'api', name: 'x', permissions: ['devices.control'], restrictions: { maxSensitivity: 'low' } });
    await withToken(server, body.token)('POST', '/devices/a/patterns', { capability: 'vibration', pattern: HOLD });
    expect(boxes[0]!.sent.at(-1)?.value).toBe(60);
    await send('PUT', '/devices/a/adjustments/vibration', { sensitivity: 'high' });
    await vi.waitFor(() => expect(boxes[0]!.sent.at(-1)?.value).toBe(0));
  });
});

describe('Expiry', () => {
  const soon = (ms = 400) => new Date(Date.now() + ms).toISOString();

  it('of an account ends its sessions, connections, patterns and tokens by itself', async () => {
    const { guest, live, admin, guestId, server, a, createToken, cookie } = await start();
    const token = await createToken();
    const [socket, tokenSocket] = [await live(), await live({ token: token.secret })];
    await guest('POST', '/devices/a/patterns', { capability: 'vibration', pattern: HOLD });
    const expiresAt = soon();
    await admin('PATCH', `/users/${guestId}`, { expiresAt });
    expect(await socket.next()).toMatchObject({ type: 'identity', identity: { expiresAt } });
    expect((await token.send('GET', '/auth/me')).body).toMatchObject({ expiresAt });

    // Nobody sends anything meanwhile.
    expect(await Promise.all([socket.closed, tokenSocket.closed])).toEqual([4401, 4401]);
    expect(Math.abs(Date.now() - Date.parse(expiresAt))).toBeLessThan(250);
    expect(server.state.read('device/a')).not.toHaveProperty(['pattern.vibration']);
    await vi.waitFor(() => expect(a.sent.at(-1)).toEqual({ capability: 'vibration', value: 0 }));

    expect((await guest('GET', '/auth/me')).status).toBe(401);
    expect(await token.send('POST', '/safety/stop')).toMatchObject({ status: 401, body: { error: { code: 'account_expired' } } });
    const login = await browser(server)('POST', '/auth/login', { username: 'guest', password: PASSWORD });
    expect(login).toMatchObject({ status: 403, body: { error: { code: 'account_expired' } } });
    expect((await admin('GET', `/users/${guestId}`)).body).toMatchObject({ expired: true });
    // Renewed: the old session stays ended.
    await admin('PATCH', `/users/${guestId}`, { expiresAt: null });
    expect((await browser(server, cookie)('GET', '/auth/me')).status).toBe(401);
    expect((await token.send('GET', '/auth/me')).status).toBe(200);
  });

  it('of a token ends that token only', async () => {
    const { live, guest, server, createToken } = await start();
    const expiresAt = soon();
    const token = await createToken({ expiresAt });
    const [socket, other] = [await live({ token: token.secret }), await live()];
    await token.send('POST', '/devices/a/patterns', { capability: 'vibration', pattern: HOLD });
    await guest('POST', '/devices/b/patterns', { capability: 'vibration', pattern: HOLD });
    expect(await socket.closed).toBe(4401);
    expect(server.state.read('device/a')).not.toHaveProperty(['pattern.vibration']);
    expect(server.state.read('device/b')).toMatchObject({ 'pattern.vibration': 'loop' });
    expect(await other.ask({ type: 'ping' })).toMatchObject({ ok: true });
    expect(await token.send('GET', '/devices')).toMatchObject({ status: 401, body: { error: { code: 'token_expired' } } });
    const late = await connect(server);
    late.send({ type: 'auth', token: token.secret });
    expect(await late.next()).toMatchObject({ ok: false, error: { code: 'token_expired' } });
    expect(await late.closed).toBe(4401);
    expect((await guest('GET', '/auth/tokens')).body).toMatchObject([{ expired: true }]);
  });

  it('counts for a request whose body arrives afterwards', async () => {
    const { server, createToken, a, admin, guestId } = await start();
    const { secret } = await createToken();
    const body = JSON.stringify({ capability: 'vibration', value: 50 });
    const { port } = server.app.server.address() as AddressInfo;
    const answer = new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest({
        port,
        host: '127.0.0.1',
        method: 'POST',
        path: '/api/v1/devices/a/commands',
        headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json', 'content-length': body.length },
      });
      request.on('response', (response) => resolve(response.resume().statusCode));
      request.on('error', reject);
      request.write(body.slice(0, 5));
      void sleep(100)
        .then(() => admin('PATCH', `/users/${guestId}`, { disabled: true }))
        .then(() => request.end(body.slice(5)));
    });
    expect(await answer).toBe(401);
    expect(a.sent).toEqual([]);
  });
});
