import { setTimeout as sleep } from 'node:timers/promises';
import { CommandRefusal, type Delivery } from '@nexumplus/sdk';
import { describe, expect, it, vi } from 'vitest';
import { refusalFor } from '../src/access/command-rights.ts';
import { openSqliteStorage } from '../src/storage/sqlite.ts';
import { parseDescriptor } from '../src/devices/descriptor.ts';
import { deferred, DOSE, FakeBox, LEVEL, REARM, startWithBoxes, useBoxes, useFake, FIXTURES, DESCRIPTOR } from './fake-integration.ts';
import { browser, connect, signInAs, startTestServer, withToken } from './helpers.ts';

const error = (status: number, code: string) => ({ status, body: { error: { code } } });

describe('devices', () => {
  it('are described, unavailable until their integration reaches them', async () => {
    const box = new FakeBox();
    const { send, entry, state } = await startWithBoxes([box]);
    expect(entry).toMatchObject({ status: 'ready', devices: ['fake_box'] });
    const [device] = (await send('GET', '/devices')).body;
    expect(device).toMatchObject({
      id: 'fake_box',
      name: 'Fake box',
      integration: 'fake',
      entry: entry.id,
      available: false,
      attributes: DESCRIPTOR.attributes,
      capabilities: DESCRIPTOR.capabilities,
      userLimits: [],
    });
    expect(await state()).toEqual({
      name: 'Fake box',
      available: false,
      revision: 1,
      'attribute.battery': null,
      'capability.level': null,
      'capability.light': null,
      'limit.level.max': 80,
      'limit.level.maxRise': null,
    });

    box.handle.setAvailable({ attributes: { battery: 50, unknown: 1 }, capabilities: { level: 12 } });
    expect(await state()).toMatchObject({ available: true, 'attribute.battery': 50, 'capability.level': 12 });
    box.handle.report({ attributes: { battery: 'full' }, capabilities: { level: 14 } });
    expect(await state()).toMatchObject({ 'attribute.battery': 50, 'capability.level': 14 });
    expect(await state()).not.toHaveProperty('attribute.unknown');
  });

  it('can be renamed without changing their id', async () => {
    const { send, server } = await startWithBoxes([new FakeBox()]);
    expect((await send('PATCH', '/devices/fake_box', { name: 'Bedroom' })).body).toMatchObject({
      id: 'fake_box',
      name: 'Bedroom',
    });
    expect(server.state.read('devices')).toMatchObject({ 'fake_box.name': 'Bedroom' });
    expect(await send('PATCH', '/devices/nope', { name: 'x' })).toMatchObject(error(404, 'unknown_device'));
  });

  it('refuses one whose description is not safe', async () => {
    const box = new FakeBox({ capabilities: [{ ...LEVEL, linkLoss: undefined }] as never });
    const { entry, send } = await startWithBoxes([box]);
    expect(entry).toMatchObject({ status: 'failed', error: expect.stringContaining('linkLoss is mandatory') });
    expect((await send('GET', '/devices')).body).toEqual([]);
  });

  it('come back after a restart with their id, name and limits, but without their values', async () => {
    const storage = openSqliteStorage(':memory:');
    const box = new FakeBox();
    const first = await startWithBoxes([box], { storage });
    box.handle.setAvailable({ capabilities: { level: 0, light: false } });
    await first.command(40);
    await first.send('PATCH', '/devices/fake_box', { name: 'Bedroom' });
    await first.send('PUT', '/devices/fake_box/limits/level', { max: 30, maxRise: 10 });
    await first.server.app.close();

    // This time the integration does not get to declare anything.
    useFake({ setup: () => Promise.reject(new Error('no adapter')) });
    const second = await startTestServer({ storage, integrationsPath: FIXTURES });
    await second.integrations.settled();
    const send = browser(second, first.cookie);
    expect((await send('GET', '/entries')).body).toMatchObject([{ status: 'failed', error: 'no adapter' }]);
    expect((await send('GET', '/devices')).body).toMatchObject([
      {
        id: 'fake_box',
        name: 'Bedroom',
        available: false,
        capabilities: DESCRIPTOR.capabilities,
        userLimits: [{ capability: 'level', max: 30, maxRise: 10 }],
      },
    ]);
    expect((await send('GET', '/devices/fake_box/state')).body).toMatchObject({ 'capability.level': null });

    const again = new FakeBox();
    useBoxes(again);
    await send('POST', `/entries/${first.entry.id}/reload`);
    again.handle.setAvailable();
    expect((await send('GET', '/devices')).body).toMatchObject([{ id: 'fake_box', name: 'Bedroom', available: true }]);
    await second.app.close();
    storage.close();
  });

  it('never replay a command after an absence: what is not reported is made safe', async () => {
    const box = new FakeBox();
    const { command, state } = await startWithBoxes([box]);
    box.handle.setAvailable({ capabilities: { level: 0, light: false } });
    await command(40);
    await command(true, 'light');
    box.handle.setUnavailable();
    expect(await state()).toMatchObject({ available: false, 'capability.level': null, 'capability.light': null });

    box.sent.length = 0;
    box.handle.setAvailable({ capabilities: { light: true } });
    await sleep(20);
    expect(box.sent).toEqual([{ capability: 'level', value: 0 }]);
    expect(await state()).toMatchObject({ 'capability.level': 0, 'capability.light': true });
  });

  it('that stop by themselves without a link are not sent anything when they come back', async () => {
    const box = new FakeBox({ capabilities: [{ ...LEVEL, linkLoss: 'stops' }] });
    const { state } = await startWithBoxes([box]);
    box.handle.setAvailable();
    await sleep(20);
    expect(box.sent).toEqual([]);
    expect(await state()).toMatchObject({ 'capability.level': 0 });
  });

  it('may be described again', async () => {
    const box = new FakeBox();
    const { send, state } = await startWithBoxes([box]);
    box.handle.setAvailable({ attributes: { battery: 40 }, capabilities: { level: 5, light: true } });
    box.handle.describe({ ...DESCRIPTOR, info: { firmware: '2.0' }, capabilities: [LEVEL] });
    expect((await send('GET', '/devices/fake_box')).body).toMatchObject({ revision: 2, info: { firmware: '2.0' } });
    expect(await state()).toMatchObject({ revision: 2, 'attribute.battery': 40, 'capability.level': 5 });
    expect(await state()).not.toHaveProperty('capability.light');
  });

  it('complete what is known of the hardware without disturbing what is under way', async () => {
    const box = new FakeBox({ info: { model: 'Box' } });
    const { send, command, state } = await startWithBoxes([box]);
    box.handle.setAvailable({ capabilities: { level: 10, light: false } });
    const answer = deferred<'confirmed'>();
    box.answer = () => answer.promise;
    const sent = command(20);
    await vi.waitFor(() => expect(box.sent).toHaveLength(1));
    box.handle.setInfo({ firmware: '2.106' });
    answer.resolve('confirmed');
    expect((await sent).status).toBe(200);
    expect(await state()).toMatchObject({ revision: 2, 'capability.level': 20 });
    expect((await send('GET', '/devices/fake_box')).body).toMatchObject({ info: { model: 'Box', firmware: '2.106' } });
  });

  it('are only read while someone watches them and they answer', async () => {
    const box = new FakeBox();
    const events: string[] = [];
    box.watch = () => {
      events.push('start');
      box.handle.report({ attributes: { battery: 70 } });
      return () => void events.push('stop');
    };
    const { server } = await startWithBoxes([box]);
    box.handle.setAvailable();
    expect(events).toEqual([]);
    const { state, unsubscribe } = server.state.subscribe('device/fake_box', () => {});
    expect(state).toMatchObject({ 'attribute.battery': 70 });
    box.handle.setUnavailable();
    box.handle.setAvailable();
    unsubscribe();
    expect(events).toEqual(['start', 'stop', 'start', 'stop']);
  });

  it('keep an id for good: only the same device gets it back', async () => {
    const box = new FakeBox();
    const { send, server, entry } = await startWithBoxes([box]);
    const removed = vi.fn();
    server.state.subscribe('device/fake_box', () => {}, removed);
    expect((await send('DELETE', '/devices/fake_box')).status).toBe(204);
    expect(removed).toHaveBeenCalledOnce();
    expect((await send('GET', '/entries')).body).toEqual([]);
    expect(server.state.read('devices')).toEqual({});
    expect(await send('POST', `/entries/${entry.id}/reload`)).toMatchObject(error(404, 'unknown_entry'));

    useBoxes(new FakeBox({ key: 'two' }));
    expect((await send('POST', '/flows', { integration: 'fake' })).body.entry.devices).toEqual(['fake_box_2']);
    useBoxes(new FakeBox());
    expect((await send('POST', '/flows', { integration: 'fake' })).body.entry.devices).toEqual(['fake_box']);
  });

  it('that their entry still provides are removed with it', async () => {
    const { send, entry } = await startWithBoxes([new FakeBox(), new FakeBox({ key: 'two' })]);
    expect(await send('DELETE', '/devices/fake_box')).toMatchObject(error(409, 'device_in_use'));
    useBoxes(new FakeBox());
    await send('POST', `/entries/${entry.id}/reload`);
    expect((await send('DELETE', '/devices/fake_box_2')).status).toBe(204);
    expect((await send('DELETE', `/entries/${entry.id}`)).status).toBe(204);
    expect((await send('GET', '/devices')).body).toEqual([]);
  });
});

describe('what only a person may do', () => {
  const PATTERN = { points: [{ atMs: 0, value: 1 }, { atMs: 1_000, value: 5 }] };

  async function start() {
    const box = new FakeBox({ capabilities: [...DESCRIPTOR.capabilities!, REARM, DOSE] });
    const stop = vi.fn<NonNullable<FakeBox['stop']>>(async () => 'confirmed');
    box.stop = stop;
    const started = await startWithBoxes([box]);
    const { server, userId } = started;
    box.handle.setAvailable({ capabilities: { level: 0, light: false } });
    await server.app.listen({ host: '127.0.0.1', port: 0 });
    const createToken = (restrictions?: { maxSensitivity: 'high' }) => {
      const { auth } = server.accounts.openSession(server.accounts.getUser(userId));
      return server.accounts.createAccessToken(auth, { kind: 'api', name: 'Script', permissions: ['devices.view', 'devices.control'], restrictions }).secret;
    };
    return { ...started, box, stop, createToken };
  }

  it('is shown as such', async () => {
    const { send } = await start();
    const { capabilities } = (await send('GET', '/devices/fake_box')).body as { capabilities: object[] };
    expect(capabilities).toContainEqual(REARM);
    expect(capabilities[0]).not.toHaveProperty('isPersonOnly');
    expect(JSON.stringify((await send('GET', '/openapi.json')).body)).toContain('isPersonOnly');
  });

  it('is accepted from a session and from an API token, over HTTP and the WebSocket', async () => {
    const { server, box, cookie, command, createToken } = await start();
    const secret = createToken();
    expect(await command(undefined, 'rearm')).toMatchObject({ status: 200, body: { delivery: 'confirmed' } });
    expect((await withToken(server, secret)('POST', '/devices/fake_box/commands', { capability: 'rearm' })).status).toBe(200);
    const page = await connect(server, { cookie });
    page.send({ id: 1, type: 'command', device: 'fake_box', capability: 'rearm' });
    expect(await page.next()).toMatchObject({ id: 1, ok: true });
    const script = await connect(server);
    script.send({ id: 1, type: 'auth', token: secret });
    expect(await script.next()).toMatchObject({ ok: true });
    script.send({ id: 2, type: 'command', device: 'fake_box', capability: 'rearm' });
    expect(await script.next()).toMatchObject({ id: 2, ok: true });
    expect(box.sent.map(({ capability }) => capability)).toEqual(Array(4).fill('rearm'));
    expect((await command(5, 'dose')).status).toBe(200);
  });

  it('obeys every other rule', async () => {
    const { server, box, send, command, createToken } = await start();
    const viewer = browser(server, (await signInAs(server, 'viewer')).cookie);
    expect(await viewer('POST', '/devices/fake_box/commands', { capability: 'rearm' })).toMatchObject(error(403, 'forbidden'));
    const limited = withToken(server, createToken({ maxSensitivity: 'high' }));
    expect(await limited('POST', '/devices/fake_box/commands', { capability: 'rearm' })).toMatchObject(error(403, 'sensitivity_too_high'));
    await send('POST', '/safety/stop');
    expect(await command(undefined, 'rearm')).toMatchObject(error(409, 'general_stop_active'));
    expect(box.sent).toEqual([]);
  });

  it('is no pattern, whoever starts it', async () => {
    const { box, send } = await start();
    for (const capability of ['dose', 'rearm']) {
      expect(await send('POST', '/devices/fake_box/patterns', { capability, pattern: PATTERN })).toMatchObject(error(403, 'person_only'));
    }
    expect(box.sent).toEqual([]);
  });

  it('is never sent by a stop, its release or a reconnection', async () => {
    const { box, stop, send, command } = await start();
    await command(5, 'dose');
    box.sent.length = 0;
    await send('POST', '/safety/stop');
    expect(stop.mock.calls[0]![0].safeValues).toMatchObject({ rearm: null, dose: null });
    // One by one, when that fails.
    stop.mockRejectedValue(new Error('No answer'));
    await send('POST', '/safety/stop');
    await send('POST', '/safety/release');
    box.handle.setUnavailable();
    box.handle.setAvailable();
    await vi.waitFor(() => expect(box.sent.map(({ capability }) => capability)).toContain('light'));
    expect(box.sent.filter(({ capability }) => capability === 'rearm' || capability === 'dose')).toEqual([]);
  });

  it.each([
    [{ ...DOSE, safeValue: 0 }, 'needs a null safeValue'],
    [{ ...DOSE, isAdjustable: true }, 'does not go with isAdjustable'],
    [{ ...DOSE, pattern: { stepMs: 100, pointsPerFrame: 1 } }, 'does not go with a pattern'],
    [{ ...LEVEL, key: 'fed', pattern: { stepMs: 100, pointsPerFrame: 1, with: ['dose'] } }, 'is for a person only'],
  ])('is refused when the server could send it by itself (%#)', (capability, reason) => {
    const others = capability.key === 'dose' ? [] : [DOSE];
    expect(() => parseDescriptor({ key: 'x', name: 'X', capabilities: [capability, ...others] })).toThrow(reason);
  });
});

describe('commands', () => {
  async function startReady(box = new FakeBox(), options = {}) {
    const started = await startWithBoxes([box], options);
    box.handle.setAvailable({ capabilities: { level: 0, light: false } });
    return { box, ...started };
  }

  it('reach the device, and the live value follows', async () => {
    const { box, command, state } = await startReady();
    expect(await command(40)).toMatchObject({
      status: 200,
      body: {
        device: 'fake_box',
        capability: 'level',
        requested: 40,
        applied: 40,
        limited: false,
        limitedBy: null,
        durationMs: null,
        delivery: 'confirmed',
      },
    });
    expect((await command(undefined, 'beep')).body).toMatchObject({ applied: null });
    expect(box.sent).toEqual([
      { capability: 'level', value: 40 },
      { capability: 'beep', value: null },
    ]);
    expect(await state()).toMatchObject({ 'capability.level': 40 });
  });

  it('are refused with the reason', async () => {
    const { box, command, send } = await startReady();
    expect(await command(1, 'level', 'nope')).toMatchObject(error(404, 'unknown_device'));
    expect(await command(1, 'nope')).toMatchObject(error(404, 'unknown_capability'));
    expect(await command('40')).toMatchObject(error(400, 'invalid_value'));
    expect(await command(undefined)).toMatchObject(error(400, 'invalid_value'));
    expect(await command(1, 'beep')).toMatchObject(error(400, 'invalid_value'));
    expect(await command(101)).toMatchObject(error(400, 'value_out_of_range'));
    expect(await send('POST', '/devices/fake_box/commands', { capability: 'level', value: 1, extra: 1 })).toMatchObject(
      error(400, 'invalid_request'),
    );
    box.handle.setUnavailable();
    expect(await command(1)).toMatchObject(error(409, 'device_unavailable'));
    expect(box.sent).toEqual([]);
  });

  it('report a device that fails, stays silent or disappears meanwhile', async () => {
    const { box, command, state } = await startReady(new FakeBox(), { timeouts: { commandMs: 50, stopMs: 50 } });
    box.answer = () => {
      throw new Error('thrown, not rejected');
    };
    expect(await command(10)).toMatchObject(error(502, 'delivery_failed'));
    expect(await state()).toMatchObject({ 'capability.level': 0 });

    box.answer = () => new Promise(() => {});
    expect(await command(10)).toMatchObject(error(504, 'delivery_timeout'));
    expect(await state()).toMatchObject({ 'capability.level': null });

    const answer = deferred<Delivery>();
    box.answer = () => answer.promise;
    const pending = command(20);
    await vi.waitFor(() => expect(box.sent.at(-1)).toMatchObject({ value: 20 }));
    box.handle.setUnavailable();
    answer.resolve('confirmed');
    expect(await pending).toMatchObject(error(409, 'device_unavailable'));
    expect(await state()).toMatchObject({ available: false, 'capability.level': null });
  });

  it('are lowered to the limit of the integration, then to the one of the user', async () => {
    const { box, command, send, state } = await startReady();
    expect((await command(95)).body).toMatchObject({ requested: 95, applied: 80, limited: true });
    const limited = await send('PUT', '/devices/fake_box/limits/level', { max: 30 });
    expect(limited.body.userLimits).toEqual([{ capability: 'level', max: 30, maxRise: null }]);
    // The present value was above: it is lowered at once.
    await vi.waitFor(async () => expect(await state()).toMatchObject({ 'capability.level': 30, 'limit.level.max': 30 }));
    expect((await command(95)).body).toMatchObject({ applied: 30, limited: true });
    expect(box.sent.map(({ value }) => value)).toEqual([80, 30, 30]);

    await send('PUT', '/devices/fake_box/limits/level', { max: null });
    expect((await command(70)).body).toMatchObject({ applied: 70, limited: false });
  });

  it('can only be limited within what the integration declares', async () => {
    const { send } = await startReady();
    const limit = (body: object, capability = 'level') => send('PUT', `/devices/fake_box/limits/${capability}`, body);
    expect(await limit({ max: 81 })).toMatchObject(error(400, 'limit_out_of_range'));
    expect(await limit({ max: -1 })).toMatchObject(error(400, 'limit_out_of_range'));
    expect(await limit({ max: 10, maxRise: 0 })).toMatchObject(error(400, 'invalid_request'));
    expect(await limit({ max: 1 }, 'light')).toMatchObject(error(400, 'not_limitable'));
    expect(await limit({ max: 1 }, 'nope')).toMatchObject(error(404, 'unknown_capability'));
  });

  it('start from the limit the integration advises, which the user may raise or remove', async () => {
    const storage = openSqliteStorage(':memory:');
    const cautious = { ...LEVEL, initialLimit: { max: 20, maxRise: 30 } };
    const { command, send, server, cookie, entry } = await startReady(new FakeBox({ capabilities: [cautious] }), { storage });
    const limits = async (via = send) => (await via('GET', '/devices/fake_box')).body.userLimits as unknown;
    expect(await limits()).toEqual([{ capability: 'level', max: 20, maxRise: 30 }]);
    expect((await command(60)).body).toMatchObject({ applied: 20, limited: true, delivery: 'ramping' });
    await send('PUT', '/devices/fake_box/limits/level', { max: null });
    expect((await command(80)).body).toMatchObject({ applied: 80, limited: false });

    // Once only: neither a new start, nor another description, brings it back.
    await send('POST', `/entries/${entry.id}/reload`);
    expect(await limits()).toEqual([]);
    await server.app.close();
    const again = new FakeBox({ capabilities: [cautious] });
    useBoxes(again);
    const second = await startTestServer({ storage, integrationsPath: FIXTURES });
    await second.integrations.settled();
    again.handle.describe({ ...DESCRIPTOR, capabilities: [{ ...cautious, name: 'Renamed' }] });
    expect(await limits(browser(second, cookie))).toEqual([]);
    await second.app.close();
    storage.close();
  });

  it('start from it too when a new version of the integration brings it, unless the user already chose', async () => {
    const { box, send } = await startReady();
    box.handle.setAvailable({ capabilities: { level: 70 } });
    await send('PUT', '/devices/fake_box/limits/level', { max: null, maxRise: 7 });
    const other = { ...LEVEL, key: 'other' };
    box.handle.describe({
      ...DESCRIPTOR,
      capabilities: [
        { ...LEVEL, initialLimit: { max: 20, maxRise: 30 } },
        { ...other, initialLimit: { max: 10 } },
      ],
    });
    expect((await send('GET', '/devices/fake_box')).body.userLimits).toEqual([
      { capability: 'level', max: 20, maxRise: 7 },
      { capability: 'other', max: 10, maxRise: null },
    ]);
  });

  it('tell the ceilings in force to a device that has its own', async () => {
    const box = new FakeBox({ capabilities: [{ ...LEVEL, initialLimit: { max: 40 } }, DESCRIPTOR.capabilities![1]!] });
    const told: unknown[] = [];
    box.setCeilings = (ceilings) => {
      told.push(ceilings);
      throw new Error('a failure here is only logged');
    };
    const { send } = await startWithBoxes([box]);
    // Before it is even reachable, and only when it changes.
    expect(told).toEqual([{ level: 40 }]);
    await send('PUT', '/devices/fake_box/limits/level', { max: 60, maxRise: 5 });
    await send('PUT', '/devices/fake_box/limits/level', { max: 60, maxRise: 6 });
    await send('PUT', '/devices/fake_box/limits/level', { max: null });
    box.handle.describe({ ...DESCRIPTOR, capabilities: [{ ...LEVEL, limits: { max: 50 } }] });
    expect(told.slice(1)).toEqual([{ level: 60 }, { level: 80 }, { level: 50 }]);
  });

  it('are refused in the words of the integration', async () => {
    const { box, command, send, state } = await startReady();
    box.answer = () => Promise.reject(new CommandRefusal('lid_open', 'The lid is open'));
    const refused = {
      status: 409,
      body: {
        error: {
          code: 'command_refused',
          message: 'The lid is open',
          refusal: { integration: 'fake', code: 'lid_open' },
        },
      },
    };
    expect(await command(10)).toMatchObject(refused);
    expect(await state()).toMatchObject({ available: true, 'capability.level': 0 });
    const points = [{ atMs: 0, value: 5 }, { atMs: 500, value: 10 }];
    expect(await send('POST', '/devices/fake_box/patterns', { capability: 'level', pattern: { points } })).toMatchObject(refused);
  });

  it('are forgotten when the device put itself back', async () => {
    const { box, command, send, state } = await startReady();
    await send('PUT', '/devices/fake_box/limits/level', { max: null, maxRise: 50 });
    await command(80);
    box.handle.override({ level: 0, unknown: 3 });
    const { length } = box.sent;
    await sleep(300);
    expect(box.sent).toHaveLength(length);
    expect(await state()).toMatchObject({ 'capability.level': 0 });
  });

  it('rise at the speed the user allows', async () => {
    const { box, command, send, state } = await startReady();
    await send('PUT', '/devices/fake_box/limits/level', { max: null, maxRise: 50 });
    const startedAt = performance.now();
    expect((await command(20)).body).toMatchObject({ applied: 20, limited: false, delivery: 'ramping' });
    expect(Number((await state())['capability.level'])).toBeLessThan(20);
    await vi.waitFor(async () => expect(await state()).toMatchObject({ 'capability.level': 20 }), { timeout: 2_000 });
    expect(performance.now() - startedAt).toBeGreaterThan(350);
    expect(box.sent.length).toBeGreaterThan(2);
    expect((await command(3)).body).toMatchObject({ delivery: 'confirmed' });
  });

  it('replace each other when they come too fast', async () => {
    const { box, command } = await startReady(new FakeBox({ minCommandIntervalMs: 60 }));
    const results = await Promise.all([10, 20, 30, 40].map((value) => command(value)));
    expect(box.sent.map(({ value }) => value)).toEqual([10, 40]);
    expect(results.map(({ body }) => body.delivery as string)).toEqual(['confirmed', 'superseded', 'superseded', 'confirmed']);
  });

  it('are only accepted from who may send them, by one function', async () => {
    const { server, command, box } = await startReady();
    const device = server.devices.get('fake_box');
    const capability = device.findCapability('level')!;
    for (const [role, isAllowed] of [['viewer', false], ['controller', true]] as const) {
      const { cookie, id } = await signInAs(server, role);
      const auth = server.accounts.openSession(server.accounts.getUser(id)).auth;
      expect(refusalFor({ auth, device, capability })).toBe(isAllowed ? null : 'forbidden');
      const response = await browser(server, cookie)('POST', '/devices/fake_box/commands', {
        capability: 'level',
        value: 5,
      });
      expect(response.status).toBe(isAllowed ? 200 : 403);
      const direct = server.commands.execute(auth, { device: 'fake_box', capability: 'level', value: 6 });
      if (isAllowed) await expect(direct).resolves.toMatchObject({ applied: 6 });
      else await expect(direct).rejects.toMatchObject({ code: 'forbidden' });
    }
    expect((await command(1)).status).toBe(200);
    expect(box.sent.map(({ value }) => value)).toEqual([5, 6, 1]);
  });

  it('are observable with who sent them, access token included', async () => {
    const { server, command, userId } = await startReady();
    const accepted = vi.fn();
    server.commands.onAccepted(() => {
      throw new Error('a listener must not get in the way');
    });
    server.commands.onAccepted(accepted);
    await command(95);
    await command(101);
    const { secret, record } = server.accounts.createAccessToken(
      server.accounts.openSession(server.accounts.getUser(userId)).auth,
      { kind: 'api', name: 'Assistant', permissions: ['devices.control'] },
    );
    await withToken(server, secret)('POST', '/devices/fake_box/commands', { capability: 'level', value: 5 });
    const common = { at: expect.any(Number), userId, device: 'fake_box', capability: 'level', durationMs: null };
    expect(accepted.mock.calls).toEqual([
      [{ ...common, tokenId: null, requested: 95, applied: 80, limitedBy: 'device' }],
      [{ ...common, tokenId: record.id, requested: 5, applied: 5, limitedBy: null }],
    ]);
  });
});
