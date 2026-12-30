import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import type { Capability } from '@nexumplus/sdk';
import { parseDescriptor } from '../src/devices/descriptor.ts';
import { openSqliteStorage } from '../src/storage/sqlite.ts';
import { deferred, FakeBox, FIXTURES, LEVEL, startWithBoxes, useBoxes } from './fake-integration.ts';
import { browser, signInAs, startTestServer } from './helpers.ts';

const TIMEOUTS = { timeouts: { stopMs: 60 } };

const position = {
  ...LEVEL,
  key: 'stroke',
  kind: 'position' as const,
  duration: { min: 0, max: 100, default: 50 },
  safeValue: null,
};

/** Boxes named by their key, so that ids are easy to read. */
function boxes<const Key extends string>(...keys: Key[]): Record<Key, FakeBox> {
  return Object.fromEntries(keys.map((key) => [key, new FakeBox({ key, name: key })])) as Record<Key, FakeBox>;
}

const outcomes = (body: { devices: { id: string; outcome: string }[] }) =>
  Object.fromEntries(body.devices.map(({ id, outcome }) => [id, outcome]));

describe('general stop', () => {
  it('stops every device at once, and tells for each whether it is certain', async () => {
    const all = boxes('confirmed', 'unconfirmed', 'silent', 'failing', 'unreachable');
    const { send, command, state, server } = await startWithBoxes(Object.values(all), TIMEOUTS);
    for (const box of Object.values(all)) box.handle.setAvailable({ capabilities: { level: 50, light: true } });
    all.unconfirmed.answer = async () => 'sent';
    all.silent.answer = () => new Promise(() => {});
    all.failing.answer = () => {
      throw new Error('misbehaves');
    };
    all.unreachable.answer = () => Promise.reject(new Error('out of range'));
    all.unreachable.handle.setUnavailable();

    const startedAt = performance.now();
    const { status, body } = await send('POST', '/safety/stop');
    expect(performance.now() - startedAt).toBeLessThan(500);
    expect(status).toBe(200);
    expect(body).toMatchObject({ active: true, stoppedAt: expect.any(String), stoppedBy: { name: 'boss' } });
    expect(outcomes(body)).toEqual({
      confirmed: 'confirmed',
      unconfirmed: 'unconfirmed',
      silent: 'unconfirmed',
      failing: 'not_sent',
      unreachable: 'not_sent',
    });
    expect(all.confirmed.sent).toEqual([
      { capability: 'level', value: 0 },
      { capability: 'light', value: false },
    ]);
    expect(await state('confirmed')).toMatchObject({ 'capability.level': 0, 'capability.light': false });
    // Nobody can say what these are doing.
    expect(await state('silent')).toMatchObject({ 'capability.level': null });
    expect(server.state.read('safety')).toMatchObject({
      active: true,
      stoppedByName: 'boss',
      'device.confirmed': 'confirmed',
      'device.unreachable': 'not_sent',
    });

    const refused = await command(5, 'level', 'confirmed');
    expect(refused).toMatchObject({ status: 409, body: { error: { code: 'general_stop_active' } } });
    expect(all.confirmed.sent).toHaveLength(2);
  });

  it('is not held up by a command that never ends, and drops what was waiting', async () => {
    const box = new FakeBox();
    const { send, command, state } = await startWithBoxes([box], TIMEOUTS);
    box.handle.setAvailable({ capabilities: { level: 0, light: false } });
    const stuck = deferred<'confirmed'>();
    box.answer = ({ value }) => (value === 60 ? stuck.promise : Promise.resolve('confirmed'));
    const first = command(60);
    await vi.waitFor(() => expect(box.sent).toHaveLength(1));
    const second = command(70);
    await sleep(20);
    expect(outcomes((await send('POST', '/safety/stop')).body)).toEqual({ fake_box: 'confirmed' });
    stuck.resolve('confirmed');
    for (const response of [await first, await second]) {
      expect(response.body.error.code).toBe('general_stop_active');
    }
    expect(box.sent.map(({ value }) => value)).toEqual([60, 0, false]);
    expect(await state()).toMatchObject({ 'capability.level': 0 });
  });

  it('ends a rise under way', async () => {
    const box = new FakeBox({ capabilities: [{ ...LEVEL, limits: { max: 80, maxRise: 20 } }] });
    const { send, command } = await startWithBoxes([box], TIMEOUTS);
    box.handle.setAvailable({ capabilities: { level: 0 } });
    await command(80);
    await vi.waitFor(() => expect(box.sent.length).toBeGreaterThan(1));
    await send('POST', '/safety/stop');
    await sleep(300);
    expect(box.sent.at(-1)).toEqual({ capability: 'level', value: 0 });
  });

  it('uses the faster stop of a device, and falls back on safe values', async () => {
    const all = boxes('quick', 'fallback');
    const uncovered = new FakeBox({ key: 'uncovered', name: 'uncovered', capabilities: [LEVEL, position] });
    all.quick.stop = async () => 'confirmed';
    all.fallback.stop = () => Promise.reject(new Error('no such order'));
    uncovered.stop = () => Promise.reject(new Error('no such order'));
    const { send } = await startWithBoxes([...Object.values(all), uncovered], TIMEOUTS);
    for (const box of [all.quick, all.fallback, uncovered]) box.handle.setAvailable({ capabilities: { level: 50 } });
    await sleep(20);
    for (const box of [all.quick, all.fallback, uncovered]) box.sent.length = 0;

    expect(outcomes((await send('POST', '/safety/stop')).body)).toEqual({
      quick: 'confirmed',
      fallback: 'confirmed',
      // Its position could only be stopped by the driver, which failed.
      uncovered: 'not_sent',
    });
    expect(all.quick.sent).toEqual([]);
    expect(all.fallback.sent).toHaveLength(2);
    expect(uncovered.sent).toEqual([{ capability: 'level', value: 0 }]);
  });

  it('can be used by a viewer, and released only by who may control', async () => {
    const box = new FakeBox();
    const { server, command, state } = await startWithBoxes([box], TIMEOUTS);
    box.handle.setAvailable({ capabilities: { level: 50, light: false } });
    const viewer = browser(server, (await signInAs(server, 'viewer')).cookie);
    const controller = browser(server, (await signInAs(server, 'controller')).cookie);
    const events = vi.fn();
    server.generalStop.onChange(events);

    expect((await viewer('POST', '/safety/stop')).body).toMatchObject({ active: true, stoppedBy: { name: 'viewer' } });
    expect((await viewer('POST', '/safety/release')).status).toBe(403);
    expect((await controller('POST', '/safety/stop')).body.stoppedBy.name).toBe('viewer');
    expect((await controller('POST', '/safety/release')).body).toEqual({
      active: false,
      stoppedAt: null,
      stoppedBy: null,
      devices: [],
    });
    expect(server.state.read('safety')).toEqual({
      active: false,
      stoppedAt: null,
      stoppedById: null,
      stoppedByName: null,
    });
    // Nothing resumes by itself.
    expect(await state()).toMatchObject({ 'capability.level': 0 });
    expect((await command(5)).status).toBe(200);
    expect(events.mock.calls.map(([event]) => (event as { action: string }).action)).toEqual(['stopped', 'stopped', 'released']);
  });

  it('cannot be released while devices are being stopped', async () => {
    const box = new FakeBox();
    const { send } = await startWithBoxes([box], TIMEOUTS);
    box.handle.setAvailable({ capabilities: { level: 0, light: false } });
    box.answer = () => new Promise(() => {});
    const stopping = send('POST', '/safety/stop');
    await vi.waitFor(async () => expect((await send('GET', '/safety')).body.active).toBe(true));
    expect((await send('POST', '/safety/release')).body.error.code).toBe('stop_in_progress');
    await stopping;
    expect((await send('POST', '/safety/release')).status).toBe(200);
  });

  it('survives a restart, and catches a device that comes back', async () => {
    const storage = openSqliteStorage(':memory:');
    const box = new FakeBox();
    box.answer = () => Promise.reject(new Error('out of range'));
    const first = await startWithBoxes([box], { storage, ...TIMEOUTS });
    const { body } = await first.send('POST', '/safety/stop');
    expect(outcomes(body)).toEqual({ fake_box: 'not_sent' });
    await first.server.app.close();

    const again = new FakeBox();
    useBoxes(again);
    const second = await startTestServer({ storage, integrationsPath: FIXTURES, ...TIMEOUTS });
    await second.integrations.settled();
    const send = browser(second, first.cookie);
    expect((await send('GET', '/safety')).body).toEqual(body);
    again.handle.setAvailable({ capabilities: { level: 60, light: false } });
    await vi.waitFor(async () => expect(outcomes((await send('GET', '/safety')).body)).toEqual({ fake_box: 'confirmed' }));
    expect(again.sent[0]).toEqual({ capability: 'level', value: 0 });
    const refused = await send('POST', '/devices/fake_box/commands', { capability: 'level', value: 5 });
    expect(refused.body.error.code).toBe('general_stop_active');
    await second.app.close();
    storage.close();
  });

  it('works when nothing can be written any more', async () => {
    const box = new FakeBox();
    const { server, send } = await startWithBoxes([box], TIMEOUTS);
    box.handle.setAvailable({ capabilities: { level: 50, light: false } });
    vi.spyOn(server.storage.settings, 'set').mockImplementation(() => {
      throw new Error('disk full');
    });
    expect(outcomes((await send('POST', '/safety/stop')).body)).toEqual({ fake_box: 'confirmed' });
  });
});

describe('a lock', () => {
  const lock: Capability = {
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
  const start = async () => {
    const box = new FakeBox({ capabilities: [LEVEL, lock] });
    const started = await startWithBoxes([box], TIMEOUTS);
    box.handle.setAvailable({ capabilities: { level: 0, lock: true } });
    const keep = (isKept: boolean, capability = 'lock') =>
      started.send('PUT', `/devices/fake_box/general-stop/${capability}`, { keep: isKept });
    return { box, keep, ...started };
  };
  const devicesOf = async (send: Awaited<ReturnType<typeof start>>['send']) =>
    (await send('POST', '/safety/stop')).body.devices as unknown;

  it('opens at a general stop, unless someone chose to leave it as it is', async () => {
    const { box, keep, send, state, server } = await start();
    expect(await devicesOf(send)).toEqual([{ id: 'fake_box', outcome: 'confirmed', kept: [] }]);
    expect(await state()).toMatchObject({ 'capability.lock': false });
    await send('POST', '/safety/release');

    expect(await state()).toMatchObject({ 'kept.lock': false });
    expect((await keep(true)).body).toMatchObject({ keptAtStop: ['lock'] });
    expect(await state()).toMatchObject({ 'kept.lock': true });
    box.handle.report({ capabilities: { level: 30, lock: true } });
    box.sent.length = 0;
    const kept = { id: 'fake_box', outcome: 'confirmed', kept: [{ capability: 'lock', value: true }] };
    expect(await devicesOf(send)).toEqual([kept]);
    expect(box.sent).toEqual([{ capability: 'level', value: 0 }]);
    expect(await state()).toMatchObject({ 'capability.level': 0, 'capability.lock': true });
    expect(server.state.read('safety')).toMatchObject({ 'kept.fake_box.lock': true });
    // Known again after a restart.
    const saved = server.storage.settings.get('general-stop') as { kept: unknown };
    expect(saved.kept).toEqual({ fake_box: kept.kept });

    // Back in reach while stopped: still left alone.
    box.handle.setUnavailable();
    box.sent.length = 0;
    box.handle.setAvailable();
    await vi.waitFor(() => expect(server.state.read('safety')).toMatchObject({ 'kept.fake_box.lock': null }));
    expect(box.sent).toEqual([{ capability: 'level', value: 0 }]);
    await send('POST', '/safety/release');
    expect(server.state.read('safety')).not.toHaveProperty(['kept.fake_box.lock']);

    // Open already: nothing to say about it.
    box.handle.report({ capabilities: { lock: false } });
    expect(await devicesOf(send)).toEqual([{ id: 'fake_box', outcome: 'confirmed', kept: [] }]);
    await send('POST', '/safety/release');
    expect((await keep(false)).body).toMatchObject({ keptAtStop: [] });
  });

  it('that was left closed can be opened without releasing the stop, and nothing else can be done', async () => {
    const { box, keep, command, send, state, server } = await start();
    const { cookie } = await signInAs(server, 'viewer');
    const viewer = browser(server, cookie);
    const refused = { status: 409, body: { error: { code: 'general_stop_active' } } };
    const accepted = vi.fn();
    server.commands.onAccepted(accepted);
    await keep(true);
    await devicesOf(send);
    box.sent.length = 0;

    expect(await command(true, 'lock')).toMatchObject(refused);
    expect(await command(undefined, 'lock')).toMatchObject(refused);
    expect(await command(0)).toMatchObject(refused);
    const body = { capability: 'lock', value: false };
    expect((await viewer('POST', '/devices/fake_box/commands', body)).status).toBe(403);
    expect(box.sent).toEqual([]);
    expect(accepted).not.toHaveBeenCalled();

    // Still closed when it could not be sent.
    box.answer = () => Promise.reject(new Error('out of range'));
    expect((await command(false, 'lock')).status).toBe(502);
    expect(server.state.read('safety')).toMatchObject({ 'kept.fake_box.lock': true });

    box.answer = async () => 'confirmed';
    expect(await command(false, 'lock')).toMatchObject({ status: 200, body: { applied: false, delivery: 'confirmed' } });
    expect(accepted).toHaveBeenLastCalledWith(expect.objectContaining({ capability: 'lock', applied: false }));
    expect(await state()).toMatchObject({ 'capability.lock': false, 'capability.level': 0 });
    expect(server.state.read('safety')).toMatchObject({ active: true, 'device.fake_box': 'confirmed' });
    expect(server.state.read('safety')).not.toHaveProperty(['kept.fake_box.lock']);
    expect((await send('GET', '/safety')).body.devices).toEqual([{ id: 'fake_box', outcome: 'confirmed', kept: [] }]);
    expect(server.storage.settings.get('general-stop')).toMatchObject({ kept: { fake_box: [] } });

    // Neither closed again, nor opened once more.
    expect(await command(false, 'lock')).toMatchObject(refused);
    expect(await command(true, 'lock')).toMatchObject(refused);
  });

  it('that the stop opened is not one that can be commanded', async () => {
    const { box, command, send } = await start();
    await devicesOf(send);
    box.sent.length = 0;
    expect((await command(false, 'lock')).body.error.code).toBe('general_stop_active');
    expect(box.sent).toEqual([]);
  });

  it('is named to a driver that stops everything by itself', async () => {
    const { box, keep, send, state } = await start();
    await keep(true);
    const stop = vi.fn(async () => 'confirmed' as const);
    box.stop = stop;
    await devicesOf(send);
    expect(stop).toHaveBeenCalledWith({ keep: ['lock'], safeValues: { level: 0, lock: false } });
    expect(await state()).toMatchObject({ 'capability.lock': true });
  });

  it('is in an unknown state when a command was on its way', async () => {
    const { box, keep, command, send } = await start();
    await keep(true);
    const answer = box.answer;
    box.answer = (sent) => (sent.capability === 'lock' ? new Promise(() => {}) : answer(sent));
    void command(false, 'lock');
    await vi.waitFor(() => expect(box.sent).toHaveLength(1));
    expect(await devicesOf(send)).toMatchObject([{ kept: [{ capability: 'lock', value: null }] }]);
  });

  it('always opens when the server stops or lets go of the device', async () => {
    const { box, keep, send } = await start();
    await keep(true);
    await send('PATCH', '/integrations/fake', { enabled: false });
    expect(box.sent.at(-1)).toEqual({ capability: 'lock', value: false });
    await send('PATCH', '/integrations/fake', { enabled: true });
    expect((await send('GET', '/devices/fake_box')).body).toMatchObject({ keptAtStop: ['lock'] });
  });

  it('is the only thing with that choice, made by who configures devices', async () => {
    const { keep, server } = await start();
    expect(await keep(true, 'level')).toMatchObject({ status: 400, body: { error: { code: 'stop_not_optional' } } });
    expect(await keep(true, 'nope')).toMatchObject({ status: 404 });
    const { cookie } = await signInAs(server, 'controller');
    const refused = await browser(server, cookie)('PUT', '/devices/fake_box/general-stop/lock', { keep: true });
    expect(refused.status).toBe(403);
    expect(() => parseDescriptor({ key: 'x', name: 'X', capabilities: [{ ...LEVEL, isStopOptional: true }] })).toThrow(
      'only for a lock',
    );
  });
});

describe('what an integration cannot judge', () => {
  const vague: Capability = {
    ...LEVEL,
    key: 'flow',
    role: 'other',
    limits: { max: 90 },
    isAdjustable: true,
  };
  const valve: Capability = {
    key: 'valve',
    name: 'Valve',
    kind: 'toggle',
    role: 'other',
    sensitivity: 'high',
    safeValue: false,
    limits: { maxActiveMs: null },
    linkLoss: 'stops',
    isAdjustable: true,
  };
  /** Stops as a driver must: with what it is told. */
  class Component extends FakeBox {
    override stop = async ({ safeValues }: { safeValues: Readonly<Record<string, unknown>> }) => {
      this.stoppedWith.push(safeValues);
      return 'confirmed' as const;
    };
    readonly stoppedWith: object[] = [];
  }
  const start = async (options: Parameters<typeof startWithBoxes>[1] = {}) => {
    const box = new Component({ capabilities: [vague, valve, LEVEL] });
    const started = await startWithBoxes([box], { ...TIMEOUTS, ...options });
    const adjust = (body: object, capability = 'flow') =>
      started.send('PUT', `/devices/fake_box/adjustments/${capability}`, body);
    return { box, adjust, ...started };
  };

  it('is judged by whoever configures devices, and counts everywhere from then on', async () => {
    const { box, adjust, send, state, command } = await start();
    box.handle.setAvailable({ capabilities: { flow: 40, valve: true, level: 0 } });
    const { body } = await adjust({ safeValue: 10, sensitivity: 'critical' });
    expect(body.capabilities[0]).toMatchObject({ key: 'flow', safeValue: 10, sensitivity: 'critical' });
    expect(body.adjustments).toEqual([{ capability: 'flow', safeValue: 10, sensitivity: 'critical' }]);
    expect((await adjust({ safeValue: null }, 'valve')).status).toBe(200);
    expect(await state()).toMatchObject({ 'capability.flow': 40, 'capability.valve': true });

    await send('POST', '/safety/stop');
    expect(box.stoppedWith).toEqual([{ flow: 10, valve: null, level: 0 }]);
    expect(await state()).toMatchObject({ 'capability.flow': 10, 'capability.valve': true });
    await send('POST', '/safety/release');

    // The limits know it too.
    expect((await send('PUT', '/devices/fake_box/limits/flow', { max: 5 })).body.error.code).toBe('limit_out_of_range');
    // A return is made safe at the value chosen, and what stays is not touched.
    box.handle.setUnavailable();
    box.sent.length = 0;
    box.handle.setAvailable({ capabilities: { level: 0 } });
    await vi.waitFor(() => expect(box.sent).toEqual([{ capability: 'flow', value: 10 }]));
    expect(await state()).toMatchObject({ 'capability.valve': null });

    // What was declared, again.
    expect((await adjust({})).body).toMatchObject({ adjustments: [{ capability: 'valve', safeValue: null }] });
    const same = await adjust({ safeValue: 0, sensitivity: 'high' });
    expect(same.body.adjustments).toEqual([{ capability: 'valve', safeValue: null }]);
    expect((await command(20, 'flow')).status).toBe(200);
    await send('PATCH', '/integrations/fake', { enabled: false });
    expect(box.stoppedWith.at(-1)).toEqual({ flow: 0, valve: null, level: 0 });
  });

  it('is sent as any safe value when the driver fails to stop', async () => {
    const { box, adjust, send } = await start();
    box.handle.setAvailable({ capabilities: { flow: 40, valve: false, level: 0 } });
    await adjust({ safeValue: 10 });
    await adjust({ safeValue: true }, 'valve');
    box.stop = () => Promise.reject(new Error('no such order'));
    await send('POST', '/safety/stop');
    expect(box.sent).toEqual([
      { capability: 'flow', value: 10 },
      { capability: 'valve', value: true },
      { capability: 'level', value: 0 },
    ]);
  });

  it('survives a restart and a new description, as long as it still suits', async () => {
    const storage = openSqliteStorage(':memory:');
    const first = await start({ storage });
    await first.adjust({ safeValue: 10, sensitivity: 'low' });
    await first.server.app.close();

    const again = new Component({ capabilities: [vague, valve, LEVEL] });
    useBoxes(again);
    const second = await startTestServer({ storage, integrationsPath: FIXTURES, ...TIMEOUTS });
    await second.integrations.settled();
    const flow = () => second.devices.get('fake_box').findCapability('flow');
    expect(flow()).toMatchObject({ safeValue: 10, sensitivity: 'low' });
    again.handle.setInfo({ firmware: '2' });
    again.handle.describe({ ...again.descriptor, capabilities: [{ ...vague, name: 'Air' }] });
    expect(flow()).toMatchObject({ name: 'Air', safeValue: 10, sensitivity: 'low' });
    // Never written over what the integration declares.
    const [record] = storage.devices.listForEntry(first.entry.id);
    expect(record!.descriptor).toMatchObject({ capabilities: [{ safeValue: 0, sensitivity: 'high' }] });
    again.handle.describe({ ...again.descriptor, capabilities: [{ ...vague, min: 20, safeValue: 20 }] });
    expect(flow()).toMatchObject({ safeValue: 20, sensitivity: 'high' });
    await second.app.close();
    storage.close();
  });

  it('is refused when it makes no sense, elsewhere, or without the right', async () => {
    const { adjust, send, server } = await start();
    const code = async (body: object, capability?: string) => (await adjust(body, capability)).body.error.code as string;
    expect(await code({ safeValue: 0 }, 'level')).toBe('not_adjustable');
    expect(await code({ safeValue: 0 }, 'nope')).toBe('unknown_capability');
    expect(await code({ safeValue: 101 })).toBe('value_out_of_range');
    expect(await code({ safeValue: 'low' })).toBe('invalid_value');
    expect(await code({ safeValue: 95 })).toBe('safe_value_above_limit');
    await send('PUT', '/devices/fake_box/limits/flow', { max: 30 });
    expect(await code({ safeValue: 31 })).toBe('safe_value_above_limit');
    expect((await adjust({ sensitivity: 'harmless' })).status).toBe(400);
    const { cookie } = await signInAs(server, 'controller');
    const refused = await browser(server, cookie)('PUT', '/devices/fake_box/adjustments/flow', { safeValue: 1 });
    expect(refused.status).toBe(403);
    expect((await send('GET', '/devices/fake_box')).body.adjustments).toEqual([]);
  });

  it('must be declared with care all the same', () => {
    const parse = (capability: object) => () => parseDescriptor({ key: 'k', name: 'n', capabilities: [capability] });
    expect(parse({ ...vague, sensitivity: 'low' })).not.toThrow();
    expect(parse({ ...vague, sensitivity: 'low', limits: undefined })).toThrow('limits are mandatory');
    expect(parse({ ...vague, sensitivity: 'low', linkLoss: undefined })).toThrow('linkLoss is mandatory');
  });
});

describe('making devices safe', () => {
  it('happens when the server stops', async () => {
    const box = new FakeBox();
    const { server, command } = await startWithBoxes([box], TIMEOUTS);
    box.handle.setAvailable({ capabilities: { level: 0, light: false } });
    await command(40);
    await server.app.close();
    expect(box.sent.map(({ value }) => value)).toEqual([40, 0, false]);
    // Not a general stop: the next start is not blocked.
    expect(server.generalStop.state.active).toBe(false);
  });

  it('happens when the integration is disabled or the entry removed', async () => {
    const box = new FakeBox();
    const { send, command, entry } = await startWithBoxes([box], TIMEOUTS);
    box.handle.setAvailable({ capabilities: { level: 0, light: false } });
    await command(40);
    await send('PATCH', '/integrations/fake', { enabled: false });
    expect(box.sent.map(({ value }) => value)).toEqual([40, 0, false]);

    await send('PATCH', '/integrations/fake', { enabled: true });
    box.handle.setAvailable({ capabilities: { level: 30, light: false } });
    box.sent.length = 0;
    await send('DELETE', `/entries/${entry.id}`);
    expect(box.sent.map(({ value }) => value)).toEqual([0, false]);
  });
});
