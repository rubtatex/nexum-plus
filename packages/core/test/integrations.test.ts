import { setTimeout as sleep } from 'node:timers/promises';
import { keepConnected, type FormField, type FormResult, type IntegrationManifest } from '@nexumplus/sdk';
import { describe, expect, it, vi } from 'vitest';
import { claims } from '../src/discovery/matching.ts';
import { toItemId, type DiscoveredThing } from '../src/discovery/discovery.ts';
import type { ScanReport, Scanner } from '../src/discovery/scanner.ts';
import { demoScanner } from '../src/discovery/demo-scanner.ts';
import { checkForm } from '../src/integrations/form.ts';
import { openSqliteStorage } from '../src/storage/sqlite.ts';
import { deferred, FakeBox, FIXTURES, startWithBoxes, useBoxes, useFake } from './fake-integration.ts';
import { browser, onboard, signInAs, startTestServer } from './helpers.ts';

const error = (status: number, code: string) => ({ status, body: { error: { code } } });

/** The real integrations of the repository: only the virtual one for now. */
async function startWithVirtual(options: Parameters<typeof startTestServer>[0] = {}) {
  const server = await startTestServer({ scanners: [demoScanner], ...options });
  const { cookie } = await onboard(server);
  return { server, cookie, send: browser(server, cookie) };
}

async function startWithFixtures(options: Parameters<typeof startTestServer>[0] = {}) {
  const server = await startTestServer({ integrationsPath: FIXTURES, ...options });
  const { cookie } = await onboard(server);
  return { server, cookie, send: browser(server, cookie) };
}

describe('integrations', () => {
  it('are listed from their manifest, without importing anything', async () => {
    const { send } = await startWithFixtures();
    const { body } = await send('GET', '/integrations');
    // The one whose manifest is wrong is left out.
    expect((body as { id: string }[]).map(({ id }) => id)).toEqual(['broken', 'fake', 'never', 'outdated']);
    expect(body[2]).toEqual({
      id: 'never',
      name: 'Never',
      description: null,
      version: '1.0.0',
      official: false,
      enabled: false,
      error: null,
      entries: 0,
    });
    expect(await send('POST', '/flows', { integration: 'never' })).toMatchObject(error(409, 'integration_disabled'));
    expect(await send('POST', '/flows', { integration: 'nope' })).toMatchObject(error(404, 'unknown_integration'));
    expect(await send('PATCH', '/integrations/nope', { enabled: true })).toMatchObject(error(404, 'unknown_integration'));
    expect(globalThis).not.toHaveProperty('neverWasImported');
  });

  it('that do not load say why, and do not prevent the server from starting', async () => {
    const storage = openSqliteStorage(':memory:');
    const { send, server, cookie } = await startWithFixtures({ storage });
    expect((await send('PATCH', '/integrations/broken', { enabled: true })).body).toMatchObject({
      enabled: true,
      error: 'broken on purpose',
    });
    expect((await send('PATCH', '/integrations/outdated', { enabled: true })).body.error).toContain('version 999');
    expect(await send('POST', '/flows', { integration: 'broken' })).toMatchObject(error(502, 'integration_failed'));
    await server.app.close();

    const again = await startTestServer({ storage, integrationsPath: FIXTURES });
    const { body } = await browser(again, cookie)('GET', '/integrations');
    expect((body as { enabled: boolean }[]).filter(({ enabled }) => enabled)).toHaveLength(2);
    await again.app.close();
    storage.close();
  });

  it('keep their devices, hidden, while disabled', async () => {
    const box = new FakeBox();
    const { send, server, entry } = await startWithBoxes([box]);
    await send('PATCH', '/devices/fake_box', { name: 'Bedroom' });
    await send('PATCH', '/integrations/fake', { enabled: false });
    expect((await send('GET', '/devices')).body).toEqual([]);
    expect((await send('GET', '/entries')).body).toMatchObject([{ id: entry.id, status: 'disabled', devices: [] }]);
    expect(server.state.permissionFor('device/fake_box')).toBeUndefined();
    expect(await send('POST', `/entries/${entry.id}/reload`)).toMatchObject(error(409, 'integration_disabled'));
    // What it still says no longer counts.
    box.handle.setAvailable();

    await send('PATCH', '/integrations/fake', { enabled: true });
    expect((await send('GET', '/devices')).body).toMatchObject([{ id: 'fake_box', name: 'Bedroom', available: false }]);
  });

  it('that never finish starting are given up, and closed if they finish later', async () => {
    const { send } = await startWithFixtures({ timeouts: { setupMs: 30 } });
    const setup = deferred<() => void>();
    const teardown = vi.fn();
    useFake({ setup: () => setup.promise });
    await send('PATCH', '/integrations/fake', { enabled: true });
    const { body } = await send('POST', '/flows', { integration: 'fake' });
    expect(body.entry).toMatchObject({ status: 'failed', error: expect.stringContaining('too long') });
    setup.resolve(teardown);
    await vi.waitFor(() => expect(teardown).toHaveBeenCalledOnce());
  });

  it('are closed with their entry, even badly', async () => {
    const { send } = await startWithFixtures();
    let signal: AbortSignal | undefined;
    useFake({
      setup: (entry) => {
        signal = entry.signal;
        return () => Promise.reject(new Error('cannot close'));
      },
    });
    await send('PATCH', '/integrations/fake', { enabled: true });
    const { body } = await send('POST', '/flows', { integration: 'fake' });
    expect((await send('DELETE', `/entries/${body.entry.id}`)).status).toBe(204);
    expect(signal?.aborted).toBe(true);
  });

  it('are translated by files next to their manifest', async () => {
    const { send, server } = await startWithFixtures();
    // A bad file only loses its own translations.
    expect((await send('GET', '/translations/fr')).body).toEqual({ fake: { Fake: 'Factice', 'Level {n}': 'Niveau {n}' } });
    expect((await send('GET', '/translations/en')).body).toEqual({});
    expect(await send('GET', '/translations/..')).toMatchObject({ status: expect.any(Number) });
    expect((await send('GET', '/translations/fr-CH')).status).toBe(400);
    // Cards are for everyone who sees devices.
    const { cookie } = await signInAs(server, 'viewer');
    expect((await browser(server, cookie)('GET', '/translations/fr')).status).toBe(200);
    expect((await send('GET', '/integrations')).body).toContainEqual(expect.objectContaining({ name: 'Fake' }));
  });

  it('are managed by an administrator only', async () => {
    const { server } = await startWithFixtures();
    const send = browser(server, (await signInAs(server, 'controller')).cookie);
    for (const path of ['/integrations', '/entries', '/discovery']) expect((await send('GET', path)).status).toBe(403);
    expect((await send('GET', '/devices')).status).toBe(200);
  });
});

describe('config flows', () => {
  it('of the virtual integration lead to its two devices', async () => {
    const { send, cookie, server } = await startWithVirtual();
    await send('PATCH', '/integrations/virtual', { enabled: true });
    const started = await send('POST', '/flows', { integration: 'virtual' });
    expect(started).toMatchObject({
      status: 200,
      body: { type: 'form', integration: 'virtual', step: 'name', fields: [{ key: 'name', type: 'text' }], errors: [] },
    });
    const flow = `/flows/${started.body.id}`;
    const answer = (step: string, values: object) => send('POST', flow, { step, values });

    expect((await answer('name', { name: '', colour: 'red' })).body).toMatchObject({
      type: 'form',
      step: 'name',
      errors: [
        { field: 'colour', code: 'unknown_field' },
        { field: 'name', code: 'required' },
      ],
    });
    expect((await send('GET', flow)).body.errors).toHaveLength(2);
    expect(await answer('features', {})).toMatchObject(error(409, 'wrong_step'));
    expect((await answer('name', { name: 'Living room' })).body).toMatchObject({ step: 'features', errors: [] });
    expect((await answer('features', { channels: '9', lock: 1 })).body.errors).toMatchObject([
      { field: 'channels', code: 'invalid_option' },
      { field: 'lock', code: 'invalid_type' },
    ]);
    const created = await answer('features', { channels: '3', lock: true });
    expect(created.body).toMatchObject({
      type: 'created',
      entry: {
        integration: 'virtual',
        title: 'Living room',
        status: 'ready',
        devices: ['living_room', 'living_room_simulator'],
      },
    });
    expect(JSON.stringify(created.body)).not.toContain('"channels"');
    expect(await send('GET', flow)).toMatchObject(error(404, 'unknown_flow'));

    // An error of the integration itself.
    const second = await send('POST', '/flows', { integration: 'virtual' });
    const taken = await send('POST', `/flows/${second.body.id}`, { step: 'name', values: { name: 'Living room' } });
    expect(taken.body.errors).toMatchObject([{ field: 'name', code: 'name_taken' }]);
    expect((await send('DELETE', `/flows/${second.body.id}`)).status).toBe(204);

    // The simulator makes the box unreachable, and brings it back.
    const command = (device: string, capability: string, value?: unknown) =>
      send('POST', `/devices/${device}/commands`, { capability, ...(value !== undefined && { value }) });
    const state = async () => (await browser(server, cookie)('GET', '/devices/living_room/state')).body as object;
    expect((await command('living_room', 'lock', true)).body.delivery).toBe('confirmed');
    expect((await command('living_room', 'stroke', 80)).body).toMatchObject({ durationMs: 500 });
    await command('living_room_simulator', 'reachable', false);
    expect(await state()).toMatchObject({ available: false });
    expect(await command('living_room', 'light', true)).toMatchObject(error(409, 'device_unavailable'));
    await command('living_room_simulator', 'reachable', true);
    expect(await state()).toMatchObject({ available: true, 'capability.lock': true, 'capability.channel_c': 0 });
    await command('living_room_simulator', 'turn_knob');
    expect(await state()).toMatchObject({ 'capability.channel_a': 5 });
  });

  it('end when they are aborted, already configured, expired or their integration is disabled', async () => {
    const { send } = await startWithFixtures({ timeouts: { flowLifetimeMs: 60 } });
    await send('PATCH', '/integrations/fake', { enabled: true });
    const start = () => send('POST', '/flows', { integration: 'fake' });
    const form: FormResult = { type: 'form', step: 's', title: 'S', fields: [] };

    useFake({ createFlow: () => ({ start: () => ({ type: 'abort', reason: 'busy', message: 'Busy' }), submit: () => form }) });
    expect((await start()).body).toMatchObject({ type: 'aborted', reason: 'busy' });

    useFake({
      createFlow: () => ({ start: () => ({ type: 'create', title: 'T', data: {}, uniqueId: 'u' }), submit: () => form }),
    });
    expect((await start()).body.type).toBe('created');
    expect((await start()).body).toMatchObject({ type: 'aborted', reason: 'already_configured' });

    let signal: AbortSignal | undefined;
    useFake({
      createFlow: (context) => {
        signal = context.signal;
        return { start: () => form, submit: () => form };
      },
    });
    const { body } = await start();
    await sleep(100);
    expect(signal?.aborted).toBe(true);
    expect(await send('GET', `/flows/${body.id}`)).toMatchObject(error(404, 'unknown_flow'));

    const other = await start();
    await send('PATCH', '/integrations/fake', { enabled: false });
    expect(await send('GET', `/flows/${other.body.id}`)).toMatchObject(error(404, 'unknown_flow'));
  });

  it('survive an integration that fails, and are bounded in number', async () => {
    const { send } = await startWithFixtures({ timeouts: { flowStepMs: 40 } });
    await send('PATCH', '/integrations/fake', { enabled: true });
    const submit = vi.fn();
    const form: FormResult = { type: 'form', step: 's', title: 'S', fields: [] };
    useFake({ createFlow: () => ({ start: () => form, submit }) });
    const { body } = await send('POST', '/flows', { integration: 'fake' });
    const answer = () => send('POST', `/flows/${body.id}`, { step: 's', values: {} });

    submit.mockRejectedValueOnce(new Error('no'));
    expect(await answer()).toMatchObject(error(502, 'flow_failed'));
    submit.mockResolvedValueOnce({ type: 'form', nonsense: true });
    expect(await answer()).toMatchObject(error(502, 'flow_failed'));
    submit.mockReturnValueOnce(new Promise(() => {}));
    const slow = answer();
    await sleep(10);
    expect(await answer()).toMatchObject(error(409, 'flow_busy'));
    expect(await slow).toMatchObject(error(502, 'flow_failed'));
    submit.mockResolvedValueOnce({ ...form, step: 'next' });
    expect((await answer()).body.step).toBe('next');

    for (let count = 1; count < 20; count += 1) await send('POST', '/flows', { integration: 'fake' });
    expect(await send('POST', '/flows', { integration: 'fake' })).toMatchObject(error(429, 'too_many_flows'));
  });

  it('check every kind of field', () => {
    const fields: FormField[] = [
      { key: 'text', label: '', type: 'text', minLength: 2, maxLength: 4, pattern: '^[a-z]+$' },
      { key: 'secret', label: '', type: 'password', maxLength: 4 },
      { key: 'number', label: '', type: 'number', min: 1, max: 9, step: 0.5 },
      { key: 'flag', label: '', type: 'boolean', required: false },
      { key: 'pick', label: '', type: 'choice', options: [{ value: 'a', label: 'A' }], required: false },
    ];
    const good = { text: 'abc', secret: 'x', number: 2.5 };
    expect(checkForm(fields, good)).toEqual({ values: good });
    const codes = (input: object) => {
      const result = checkForm(fields, { ...good, ...input });
      return 'errors' in result ? result.errors.map(({ code }) => code) : [];
    };
    expect(codes({ text: 'a' })).toEqual(['too_short']);
    expect(codes({ text: 'abcde' })).toEqual(['too_long']);
    expect(codes({ text: 'AB' })).toEqual(['invalid_format']);
    expect(codes({ secret: 'abcde' })).toEqual(['too_long']);
    expect(codes({ number: '2' })).toEqual(['invalid_type']);
    expect(codes({ number: 10 })).toEqual(['out_of_range']);
    expect(codes({ number: 2.3 })).toEqual(['invalid_step']);
    expect(codes({ flag: 'yes', pick: 'b' })).toEqual(['invalid_type', 'invalid_option']);
    expect(codes({ toString: 1 })).toEqual(['unknown_field']);
  });
});

describe('discovery', () => {
  const manifest = (properties: Record<string, string | number | boolean>, source = 'bluetooth') =>
    ({ discovery: [{ source, properties }] }) as unknown as IntegrationManifest;
  const item = (properties: Record<string, string | string[] | number>) => ({
    source: 'bluetooth',
    key: 'k',
    name: 'n',
    properties,
  });

  it('matches every property listed, with wildcards and lists', () => {
    expect(claims(manifest({ name: '47L12*' }), item({ name: '47L121000' }))).toBe(true);
    expect(claims(manifest({ name: 'coyote' }), item({ name: 'COYOTE' }))).toBe(true);
    expect(claims(manifest({ name: 'a*b*c' }), item({ name: 'a-b-b-c' }))).toBe(true);
    expect(claims(manifest({ name: 'ab*ba' }), item({ name: 'aba' }))).toBe(false);
    expect(claims(manifest({ services: '180c' }), item({ services: ['180f', '180C'] }))).toBe(true);
    expect(claims(manifest({ name: 'x*', vendor: 5 }), item({ name: 'xy' }))).toBe(false);
    expect(claims(manifest({ vendor: 5 }), item({ vendor: 5 }))).toBe(true);
    expect(claims(manifest({ name: '*' }, 'usb'), item({ name: 'x' }))).toBe(false);
    expect(claims({} as IntegrationManifest, item({ name: 'x' }))).toBe(false);
  });

  it('recommends a disabled integration, only scans while someone looks, and follows changes', async () => {
    const { send, server } = await startWithVirtual();
    expect((await send('GET', '/discovery')).body).toEqual({ scanning: false, items: [] });

    const patches: object[] = [];
    const { unsubscribe } = server.state.subscribe('discovery', ({ changes }) => void patches.push(changes));
    const found = async () => (await send('GET', '/discovery')).body.items[0] as DiscoveredThing;
    await vi.waitFor(async () => expect(await found()).toBeDefined());
    const { id, ...thing } = await found();
    expect(id).toMatch(/^demo_[0-9a-f]{16}$/);
    expect(thing).toEqual({
      source: 'demo',
      name: 'Demo box',
      status: 'new',
      present: true,
      claims: [{ integration: 'virtual', name: 'Virtual device', enabled: false }],
    });
    const topic = () => server.state.read('discovery');
    expect(topic()).toEqual({
      'scanner.demo': 'scanning',
      [`item.${id}.source`]: 'demo',
      [`item.${id}.name`]: 'Demo box',
      [`item.${id}.status`]: 'new',
      [`item.${id}.claim.virtual`]: false,
    });

    expect((await send('PATCH', `/discovery/${id}`, { ignored: true })).body.items[0].status).toBe('ignored');
    expect(topic()).toMatchObject({ [`item.${id}.status`]: 'ignored' });
    expect((await send('PATCH', `/discovery/${id}`, { ignored: false })).body.items[0].status).toBe('new');
    expect(await send('PATCH', '/discovery/nope', { ignored: true })).toMatchObject(error(404, 'unknown_item'));

    await send('PATCH', '/integrations/virtual', { enabled: true });
    expect(topic()).toMatchObject({ [`item.${id}.claim.virtual`]: true });
    unsubscribe();
    expect((await send('GET', '/discovery')).body.scanning).toBe(false);

    // Still possible once the page is closed.
    const flow = (await send('POST', '/flows', { integration: 'virtual', discovered: id })).body;
    expect(flow.fields[0].default).toBe('Demo box');
    await send('POST', `/flows/${flow.id}`, { step: 'name', values: { name: 'Demo box' } });
    await send('POST', `/flows/${flow.id}`, { step: 'features', values: { channels: '2', lock: false } });
    expect((await found()).status).toBe('configured');
    const [entry] = (await send('GET', '/entries')).body;
    await send('DELETE', `/entries/${entry.id}`);
    expect((await found()).status).toBe('new');
  });

  it('remembers what is ignored after a restart, even when it is no longer around', async () => {
    const storage = openSqliteStorage(':memory:');
    const first = await startWithVirtual({ storage });
    const { unsubscribe } = first.server.state.subscribe('discovery', () => {});
    await vi.waitFor(() => expect(first.server.discovery.list()).toHaveLength(1));
    const { id } = first.server.discovery.list()[0]!;
    await first.send('PATCH', `/discovery/${id}`, { ignored: true });
    unsubscribe();
    await first.server.app.close();

    const second = await startTestServer({ storage });
    const send = browser(second, first.cookie);
    expect((await send('GET', '/discovery')).body.items).toMatchObject([{ id, status: 'ignored', present: false }]);
    expect((await send('PATCH', `/discovery/${id}`, { ignored: false })).body.items).toEqual([]);
    await second.app.close();
    storage.close();
  });

  it('says nothing of what no integration recognises, even ignored before', async () => {
    const storage = openSqliteStorage(':memory:');
    let report: ScanReport | undefined;
    const scanner: Scanner = {
      source: 'test',
      start: (given) => {
        report = given;
        return () => {};
      },
    };
    const id = toItemId({ source: 'test', key: '1' });
    storage.ignoredDiscoveries.insert({ id, source: 'test', name: 'DoorLocker', ignoredAt: 0 });
    const { server, send } = await startWithFixtures({ storage, scanners: [scanner] });
    server.state.subscribe('discovery', () => {});
    await vi.waitFor(() => expect(report).toBeDefined());
    const names = () => server.discovery.list().map(({ name }) => name);
    const topicKeys = () => Object.keys(server.state.read('discovery') ?? {}).filter((key) => key.startsWith('item.'));
    expect(names()).toEqual(['DoorLocker']);

    report!.found({ key: '1', name: 'DoorLocker', properties: { model: 'other' } });
    report!.found({ key: '2', name: 'S62 LE', properties: {} });
    expect(names()).toEqual([]);
    expect(topicKeys()).toEqual([]);
    const unknown = toItemId({ source: 'test', key: '2' });
    expect(await send('PATCH', `/discovery/${unknown}`, { ignored: true })).toMatchObject(error(404, 'unknown_item'));

    // It says more of itself a moment later, then less.
    report!.found({ key: '2', name: 'S62 LE', properties: { model: 'fake-2' } });
    expect(names()).toEqual(['S62 LE']);
    expect(topicKeys()).toHaveLength(4);
    report!.found({ key: '1', name: 'DoorLocker', properties: { model: 'fake-1' } });
    expect(server.discovery.list().find((thing) => thing.id === id)).toMatchObject({ status: 'ignored', present: true });
    report!.found({ key: '1', name: 'DoorLocker', properties: {} });
    report!.found({ key: '2', name: 'S62 LE', properties: {} });
    expect(names()).toEqual([]);
    expect(topicKeys()).toEqual([]);
    await server.app.close();
    storage.close();
  });

  it('isolates scanners, starts and stops them in order, and lets a flow scan', async () => {
    const events: string[] = [];
    let report: ScanReport | undefined;
    const slow: Scanner = {
      source: 'test',
      start: async (given) => {
        events.push('start');
        report = given;
        await sleep(20);
        given.found({ key: '1', name: 'One', properties: { model: 'fake-1' } });
        given.found({ key: '2', name: 'Two', properties: { model: 'fake-2' } });
        given.found({ key: '4', name: 'Neighbour', properties: { model: 'other' } });
        return () => void events.push('stop');
      },
    };
    const failing: Scanner = { source: 'off', start: () => Promise.reject(new Error('no adapter')) };
    const { send, server } = await startWithFixtures({ scanners: [slow, failing] });
    server.state.subscribe('discovery', () => {}).unsubscribe();
    const { unsubscribe } = server.state.subscribe('discovery', () => {});
    await vi.waitFor(() => expect(server.discovery.list()).toHaveLength(2));
    expect(server.state.read('discovery')).toMatchObject({ 'scanner.test': 'scanning', 'scanner.off': 'failed' });
    expect(events).toEqual(['start']);
    report!.lost('2');
    expect(server.discovery.list()).toHaveLength(1);
    unsubscribe();
    await vi.waitFor(() => expect(events).toEqual(['start', 'stop']));
    report!.found({ key: '3', name: 'Late', properties: {} });
    expect(server.discovery.list()).toHaveLength(1);

    await send('PATCH', '/integrations/fake', { enabled: true });
    useFake({
      createFlow: ({ discover }) => ({
        start: async () => ({
          type: 'abort',
          reason: 'found',
          message: (await discover(60)).map(({ name }) => name).join(),
        }),
        submit: () => ({ type: 'abort', reason: '', message: '' }),
      }),
    });
    expect((await send('POST', '/flows', { integration: 'fake' })).body.message).toBe('One,Two');
    await vi.waitFor(() => expect(events).toEqual(['start', 'stop', 'start', 'stop']));
  });
});

describe('settings and guided setup', () => {
  it('belong to the installation', async () => {
    const { server, send } = await startWithVirtual();
    const viewer = browser(server, (await signInAs(server, 'viewer')).cookie);
    expect((await send('PATCH', '/settings', { name: ' Playroom ' })).body).toEqual({ name: 'Playroom' });
    expect((await viewer('GET', '/settings')).body).toEqual({ name: 'Playroom' });
    expect((await viewer('PATCH', '/settings', { name: 'x' })).status).toBe(403);
    expect((await viewer('GET', '/setup')).status).toBe(403);
    expect((await send('PATCH', '/settings', { name: '  ' })).status).toBe(400);
  });

  it('is finished once no step is pending, and does not reopen the onboarding', async () => {
    const { server, send } = await startWithVirtual();
    expect((await send('GET', '/setup')).body).toEqual({ finished: false, sound: 'pending', settings: 'pending', integrations: 'pending' });
    expect((await send('PATCH', '/setup', { sound: 'done' })).body).toEqual({ finished: false, sound: 'done', settings: 'pending', integrations: 'pending' });
    expect((await send('PATCH', '/setup', { settings: 'done' })).body.finished).toBe(false);
    const finished = { finished: true, sound: 'done', settings: 'done', integrations: 'skipped' };
    expect((await send('PATCH', '/setup', { integrations: 'skipped' })).body).toEqual(finished);
    expect((await send('GET', '/setup')).body).toEqual(finished);
    expect((await send('PATCH', '/setup', { account: 'done' })).status).toBe(400);
    expect((await browser(server)('GET', '/onboarding')).body).toMatchObject({ needed: false });
    expect((await browser(server)('PATCH', '/setup', { settings: 'pending' })).status).toBe(401);
  });

  it('does not ask for the sound where it had started before this step existed', async () => {
    const { server, send } = await startWithVirtual();
    server.storage.settings.set('setup', { settings: 'done', integrations: 'done' });
    expect((await send('GET', '/setup')).body).toEqual({ finished: true, sound: 'skipped', settings: 'done', integrations: 'done' });
  });
});

describe('keepConnected', () => {
  it('connects again after each loss, waiting longer after each failure, until aborted', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const closed = deferred<void>();
    const connect = vi
      .fn<() => Promise<{ closed: Promise<unknown> }>>()
      .mockRejectedValueOnce(new Error('1'))
      .mockRejectedValueOnce(new Error('2'))
      .mockResolvedValueOnce({ closed: closed.promise })
      .mockRejectedValue(new Error('3'));
    const onError = vi.fn();
    const done = keepConnected({ signal: controller.signal, connect, onError, minDelayMs: 100, maxDelayMs: 150 });
    await vi.advanceTimersByTimeAsync(99);
    expect(connect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(connect).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(150);
    expect(connect).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(connect).toHaveBeenCalledTimes(3);
    closed.resolve();
    await vi.advanceTimersByTimeAsync(100);
    expect(connect).toHaveBeenCalledTimes(4);
    controller.abort();
    await done;
    expect(onError).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });
});

it('a client that watches a device is told when it goes away', async () => {
  const { send, server } = await startWithBoxes([new FakeBox()]);
  useBoxes(new FakeBox());
  const removed = vi.fn();
  server.state.subscribe('device/fake_box', () => {}, removed);
  await send('PATCH', '/integrations/fake', { enabled: false });
  expect(removed).toHaveBeenCalledOnce();
});
