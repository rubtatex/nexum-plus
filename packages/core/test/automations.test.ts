import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Capability } from '@nexumplus/sdk';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Problem } from '../src/api/types.ts';
import { MIGRATIONS } from '../src/storage/migrations.ts';
import { migrate, openSqliteStorage } from '../src/storage/sqlite.ts';
import { DESCRIPTOR, DOSE, FakeBox, FIXTURES, LEVEL, REARM, startWithBoxes, useBoxes } from './fake-integration.ts';
import { browser, connect, signInAs, startTestServer, withToken, type TestServer } from './helpers.ts';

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
const OTHER: Capability = { ...LEVEL, key: 'other', name: 'Other', limits: { max: 100 } };
const FED: Capability = { ...LEVEL, key: 'fed', name: 'Fed', pattern: { stepMs: 100, pointsPerFrame: 1, with: ['pitch'] } };
const PITCH: Capability = { key: 'pitch', name: 'Pitch', kind: 'number', role: 'frequency', sensitivity: 'low', min: 0, max: 100, step: 1, unit: 'Hz', safeValue: null };

function newBox(descriptor: object = {}) {
  const box = new FakeBox({ capabilities: [...DESCRIPTOR.capabilities!, OTHER, LOCK, FED, PITCH], ...descriptor });
  box.play = async () => 'confirmed';
  return box;
}

type Send = ReturnType<typeof browser>;

async function setUp(boxes = [newBox()]) {
  const started = await startWithBoxes(boxes);
  const { send, server } = started;
  for (const box of boxes) box.handle.setAvailable({ attributes: { battery: 50 }, capabilities: { level: 0, other: 0, light: false, lock: false, fed: 0, pitch: 10 } });
  for (const box of boxes) box.sent.length = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
  const add = async (text: string, more: object = {}, as: Send = send) => {
    const response = await as('POST', '/automations', { name: 'Auto', text, ...more });
    if (response.status !== 201) throw new Error(JSON.stringify(response.body));
    return response.body as { id: string; revision: string };
  };
  return {
    ...started,
    box: boxes[0]!,
    add,
    start: (id = 'auto', as: Send = send) => as('POST', `/automations/${id}/start`, {}),
    stop: (id = 'auto') => send('POST', `/automations/${id}/stop`),
    look: (id = 'auto') => server.automations.stateOf(id),
    log: (id = 'auto') => server.automations.logOf(id).map(({ code, target }) => (target === null ? code : `${code} ${target}`)),
    sent: () => boxes[0]!.sent.map(({ capability, value }) => [capability, value]),
  };
}

const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
afterEach(() => vi.useRealTimers());

const user = (server: TestServer, id: string, changes: object) => server.accounts.updateUser('system', id, changes);

describe('a button', () => {
  it('names the start by hand, and starts nothing by itself', async () => {
    const { add, start, look, send } = await setUp();
    const made = await add('triggers: [{ button: Good night }]\nconditions: [{ capability: fake_box.light, is: true }]\nactions: [{ set: fake_box.lock, to: true }, { wait: 1s }]');
    // Something critical needs no word from its author: a person is there.
    expect(made).toMatchObject({ triggers: 0, startLabel: 'Good night', startRefusal: null, problems: [], confirm: [{ capability: 'lock' }] });
    await later(60_000);
    expect(look()).toMatchObject({ running: false, run: null });
    expect((await start()).status).toBe(200);
    expect(look()).toMatchObject({ running: true, startedBy: 'user' });
    const { body } = await send('PUT', '/automations/auto/content', { revision: made.revision, text: 'triggers: [{ button: true }, { time: "10:00" }]\nactions: [{ wait: 1s }]' });
    expect(body).toMatchObject({ triggers: 1, startLabel: null });
  });
});

describe('a run', () => {
  it('shows what it does and what comes next, and does it', async () => {
    const { add, start, look, sent } = await setUp();
    await add('actions: [{ set: fake_box.level, to: 90 }, { wait: 10s, note: Rest }, { set: fake_box.light, to: true }]');
    const answer = await start();
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ running: true, startedBy: 'user', startedByName: 'boss' });
    await later(0);
    expect(sent()).toEqual([['level', 80]]);
    expect(look()).toMatchObject({
      'lane.1.now.kind': 'wait',
      'lane.1.now.path': '/actions/1',
      'lane.1.now.note': 'Rest',
      'lane.1.now.durationMs': 10_000,
      'lane.1.next.kind': 'set',
      'lane.1.next.target': 'fake_box.light',
      'lane.1.next.value': true,
    });
    await later(10_000);
    expect(look()).toMatchObject({ running: false, result: 'completed' });
    expect(look()).not.toHaveProperty('lane.1.now.kind');
    // An end by itself leaves things as they are.
    expect(sent()).toEqual([['level', 80], ['light', true]]);
  });

  it('says what will really be applied', async () => {
    const { add, start, look } = await setUp();
    await add('actions: [{ wait: 1s }, { set: fake_box.level, to: 95 }]');
    await start();
    await later(0);
    expect(look()).toMatchObject({ 'lane.1.next.value': 95, 'lane.1.next.applied': 80 });
  });

  it('draws before it starts a step, and uses what it showed', async () => {
    const { add, start, look, sent } = await setUp();
    await add('actions: [{ repeat: 30, actions: [{ wait: { between: [1s, 9s] } }, { set: fake_box.level, to: { between: [10, 60] } }] }]');
    await start();
    await later(0);
    const shown: unknown[] = [];
    const waits = new Set<unknown>();
    for (let pass = 1; pass <= 30; pass += 1) {
      const state = look();
      expect(state).toMatchObject({ 'lane.1.now.kind': 'wait', 'lane.1.now.drawn': true, 'lane.1.now.pass': pass, 'lane.1.now.passes': 30 });
      const { 'lane.1.now.durationMs': wait } = state;
      waits.add(wait);
      shown.push(state['lane.1.next.value']);
      await later(Number(wait) - 1);
      expect(sent()).toHaveLength(pass - 1);
      await later(1);
      expect(sent().at(-1)).toEqual(['level', shown.at(-1)]);
    }
    expect(waits.size).toBeGreaterThan(5);
    expect(new Set(shown).size).toBeGreaterThan(5);
    expect(look()).toMatchObject({ result: 'completed' });
  });

  it('changes a value over time, and branches run together', async () => {
    const { add, start, look, box } = await setUp();
    await add(`actions:
  - together:
      - actions: [{ set: fake_box.level, to: 40, over: 4s }]
      - actions: [{ wait: 1s }, { set: fake_box.light, to: true }]
  - set: fake_box.other
    to: 5`);
    await start();
    await later(0);
    expect(look()).toMatchObject({ 'lane.1.now.kind': 'together', 'lane.2.now.kind': 'set', 'lane.2.now.durationMs': 4_000, 'lane.3.now.kind': 'wait' });
    await later(2_000);
    const middle = Number(box.sent.findLast(({ capability }) => capability === 'level')?.value);
    expect(middle).toBeGreaterThan(15);
    expect(middle).toBeLessThan(25);
    expect(look()).not.toHaveProperty('lane.3.now.kind');
    await later(2_100);
    expect(box.sent.findLast(({ capability }) => capability === 'level')?.value).toBe(40);
    expect(box.sent.findLast(({ capability }) => capability === 'other')?.value).toBe(5);
    expect(look()).toMatchObject({ result: 'completed' });
  });

  it('waits for a value, or for as long as it was told', async () => {
    const { add, start, look, box, sent } = await setUp();
    await add('actions: [{ wait_until: { attribute: fake_box.battery, below: 20 } }, { set: fake_box.light, to: true }, { wait_until: { attribute: fake_box.battery, above: 90 }, at_most: 5s }]');
    await start();
    await later(60_000);
    expect(sent()).toEqual([]);
    box.handle.report({ attributes: { battery: 10 } });
    await later(200);
    expect(sent()).toEqual([['light', true]]);
    await later(5_000);
    expect(look()).toMatchObject({ result: 'completed' });
  });

  it('chooses on what is true when it gets there', async () => {
    const { add, start, look, box, sent } = await setUp();
    await add('actions: [{ wait: 5s }, { choose: [{ if: { attribute: fake_box.battery, below: 20 }, actions: [{ set: fake_box.level, to: 1 }] }], else: [{ set: fake_box.level, to: 2 }] }]');
    await start();
    await later(0);
    expect(look()).toMatchObject({ 'lane.1.next.kind': 'decision', 'lane.1.next.path': '/actions/1/choose/0/if' });
    box.handle.report({ attributes: { battery: 10 } });
    await later(5_000);
    expect(sent()).toEqual([['level', 1]]);
  });

  it('that never waits goes no faster than the pace allowed', async () => {
    const { add, start, look, stop } = await setUp();
    await add('actions: [{ repeat: forever, actions: [{ choose: [{ if: { device: fake_box, is: unavailable }, actions: [{ wait: 1s }] }] }, { set: fake_box.light, to: true }] }]');
    await start();
    await later(5_000);
    // Two questions or actions per pass: 50 at once, then 20 per second.
    expect(Number(look()['lane.1.now.pass'])).toBeLessThan(80);
    await stop();
    expect(look()).toMatchObject({ running: false, result: 'stopped' });
  });

  it('that is stopped or fails brings back what it set, and nothing else', async () => {
    const { add, start, stop, look, command, sent, box } = await setUp();
    await command(7, 'other');
    await add('actions: [{ set: fake_box.level, to: 30 }, { set: fake_box.light, to: true }, { wait: 1h }]');
    await start();
    await later(0);
    box.sent.length = 0;
    await stop();
    await later(0);
    expect(sent()).toEqual([['level', 0], ['light', false]]);

    await start();
    await later(0);
    box.sent.length = 0;
    box.answer = async () => 'confirmed';
    box.handle.setUnavailable();
    expect(look()).toMatchObject({ result: 'failed', errorCode: 'device_unavailable' });
  });

  it('may ask to end safely', async () => {
    const { add, start, look, sent } = await setUp();
    await add('actions: [{ set: fake_box.level, to: 30 }, { wait: 1s }, { finish: safe }, { set: fake_box.level, to: 50 }]');
    await start();
    await later(1_000);
    expect(look()).toMatchObject({ result: 'completed' });
    expect(sent()).toEqual([['level', 30], ['level', 0]]);
  });

  it('fails when a command is refused, unless the action is optional', async () => {
    const { add, start, look, box, log, sent } = await setUp();
    await add('actions: [{ set: fake_box.level, to: 30 }, { set: fake_box.light, to: true }, { wait: 1h }]');
    const failLight = async ({ capability }: { capability: string }) => {
      if (capability === 'light') throw new Error('broken');
      return 'confirmed' as const;
    };
    box.answer = failLight;
    await start();
    await later(0);
    expect(look()).toMatchObject({ result: 'failed', errorCode: 'delivery_failed', errorPlace: '/actions/1' });
    expect(sent().at(-1)).toEqual(['level', 0]);

    await add('actions: [{ set: fake_box.light, to: true, optional: true }, { wait: 1h }]', { name: 'Second' });
    await start('second');
    await later(0);
    expect(look('second')).toMatchObject({ running: true, 'lane.1.now.kind': 'wait' });
    expect(log('second')).toEqual(['delivery_failed fake_box.light']);
  });

  it('ignores a second start, or starts again when written so', async () => {
    const { add, start, look, sent } = await setUp();
    await add('actions: [{ wait: 1h }]');
    await start();
    expect(await start()).toMatchObject({ status: 409, body: { error: { code: 'already_running' } } });

    await add('when_running: restart\nactions: [{ set: fake_box.level, to: 30 }, { wait: 10s }, { set: fake_box.level, to: 40 }, { wait: 1h }]', { name: 'Again' });
    await start('again');
    await later(10_000);
    const { run } = look('again');
    expect((await start('again')).status).toBe(200);
    await later(0);
    expect(look('again').run).not.toBe(run);
    // From 40 to 30, without going through 0.
    expect(sent()).toEqual([['level', 30], ['level', 40], ['level', 30]]);
  });

  it('starts and stops others, as its owner may', async () => {
    const { add, start, look } = await setUp();
    await add('actions: [{ wait: 1h }]', { name: 'Other' });
    await add('actions: [{ start_automation: other }, { wait: 5s }, { stop_automation: other }, { wait: 1h }]');
    await start();
    await later(0);
    expect(look('other')).toMatchObject({ running: true, startedBy: 'automation', startedByName: 'Auto' });
    await later(5_000);
    expect(look('other')).toMatchObject({ running: false, result: 'stopped' });
    expect(look()).toMatchObject({ running: true });
  });

  it('leaves a lock closed when it ends by itself, and opens it otherwise unless it is kept', async () => {
    const { add, start, stop, sent, send, log, box } = await setUp();
    await add('actions: [{ set: fake_box.lock, to: true }, { wait: 1h }]');
    await start();
    await later(0);
    await stop();
    await later(0);
    expect(sent()).toEqual([['lock', true], ['lock', false]]);

    await send('PUT', '/devices/fake_box/general-stop/lock', { keep: true });
    expect(box.sent).toHaveLength(2);
    expect((await send('GET', '/devices/fake_box/state')).body).toMatchObject({ 'kept.lock': true });
    await start();
    await later(0);
    await stop();
    await later(0);
    expect(sent().at(-1)).toEqual(['lock', true]);
    expect(log()).toContain('lock_kept fake_box.lock');
  });
});

describe('the owner of an automation', () => {
  const TEXT = 'actions: [{ set: fake_box.level, to: 60 }, { wait: 10s }, { set: fake_box.level, to: 70 }, { wait: 1h }]';

  it('is whoever last saved the content, and nothing else changes it', async () => {
    const { server, send, add, start } = await setUp();
    const { cookie } = await signInAs(server, 'controller');
    const other = browser(server, cookie);
    await add(TEXT);
    const read = async () => (await send('GET', '/automations/auto')).body as { revision: string; text: string };
    await other('PATCH', '/automations/auto', { name: 'New name', enabled: false });
    await other('PATCH', '/automations/auto', { enabled: true, starters: ['controller'] });
    await other('POST', '/automations/auto/start', {});
    await other('POST', '/automations/auto/stop');
    expect(await read()).toMatchObject({ id: 'auto', name: 'New name', owner: { name: 'boss' }, starters: ['controller'] });
    // Not even the owner is above the list.
    expect(await start()).toMatchObject({ status: 403, body: { error: { code: 'not_a_starter' } } });

    const { revision, text } = await read();
    const saved = await other('PUT', '/automations/auto/content', { revision, text });
    expect(saved).toMatchObject({ status: 200, body: { owner: { name: 'controller', token: null, status: 'active' } } });
    expect(await send('PUT', '/automations/auto/content', { revision, text })).toMatchObject({ status: 409, body: { error: { code: 'content_changed' } } });
  });

  it('lends their rights to whoever starts it, and no more', async () => {
    const { server, add, start, sent, look } = await setUp();
    const writer = await signInAs(server, 'controller', 'writer');
    await user(server, writer.id, { restrictions: { ceilings: [{ device: 'fake_box', capability: 'level', max: 40 }] } });
    const starter = await signInAs(server, 'controller', 'starter');
    await user(server, starter.id, { restrictions: { devices: [] } });
    await add(TEXT, {}, browser(server, writer.cookie));
    // Started by someone who may drive nothing: 40, as for its writer. By an administrator: no more.
    await start('auto', browser(server, starter.cookie));
    await later(0);
    expect(look()).toMatchObject({ running: true, startedByName: 'starter' });
    expect(sent()).toEqual([['level', 40]]);
    await start();
    await later(10_000);
    expect(sent()).toEqual([['level', 40], ['level', 40]]);
  });

  it('cannot save what they may not drive themselves, by any path', async () => {
    const { server, send, add } = await setUp();
    const { cookie, id } = await signInAs(server, 'controller');
    await user(server, id, { restrictions: { maxSensitivity: 'low' } });
    const limited = browser(server, cookie);
    const { revision } = await add(TEXT);
    const expected = { status: 400, body: { error: { code: 'invalid_automation', problems: [{ code: 'sensitivity_too_high', path: '/actions/0/set', line: 1 }, { path: '/actions/2/set' }] } } };
    expect(await limited('POST', '/automations', { name: 'Copy', text: TEXT })).toMatchObject(expected);
    expect(await limited('PUT', '/automations/auto/content', { revision, text: TEXT })).toMatchObject(expected);
    const { content } = (await send('GET', '/automations/auto')).body;
    expect((await limited('PUT', '/automations/auto/content', { revision, content })).status).toBe(400);
    expect((await limited('POST', '/automation-check', { text: TEXT })).body).toMatchObject({ valid: false });
    // Nor let more people use the rights of someone who has more.
    await send('PATCH', '/automations/auto', { starters: [] });
    for (const starters of [null, ['controller']]) {
      expect(await limited('PATCH', '/automations/auto', { starters })).toMatchObject({ status: 403, body: { error: { code: 'exceeds_own_rights' } } });
    }
    await send('PATCH', '/automations/auto', { enabled: false });
    expect(await limited('PATCH', '/automations/auto', { enabled: true })).toMatchObject({ status: 403 });
    expect((await limited('PATCH', '/automations/auto', { name: 'Mine' })).status).toBe(200);
    expect((await send('GET', '/automations/auto')).body.owner.name).toBe('boss');
  });

  it('is followed at once: lowered, refused, expired, disabled, deleted', async () => {
    const { server, add, start, sent, look, send, box } = await setUp();
    const writer = await signInAs(server, 'controller', 'writer');
    await add(TEXT, {}, browser(server, writer.cookie));
    await start();
    await later(0);
    await user(server, writer.id, { restrictions: { ceilings: [{ device: 'fake_box', capability: 'level', max: 25 }] } });
    expect(look()).toMatchObject({ running: true });
    await later(10_000);
    expect(sent().at(-1)).toEqual(['level', 25]);

    await user(server, writer.id, { restrictions: { devices: [] } });
    expect(look()).toMatchObject({ result: 'failed', errorCode: 'device_not_allowed' });
    await later(0);
    expect(sent().at(-1)).toEqual(['level', 0]);
    expect(await start()).toMatchObject({ status: 409, body: { error: { code: 'invalid_automation' } } });

    await user(server, writer.id, { restrictions: { devices: null, ceilings: [] }, expiresAt: Date.now() + 5_000 });
    await start();
    await later(0);
    expect(look()).toMatchObject({ running: true });
    await later(5_100);
    expect(look()).toMatchObject({ result: 'failed', errorCode: 'owner_unavailable' });
    expect(sent().at(-1)).toEqual(['level', 0]);
    expect(await start()).toMatchObject({ status: 409, body: { error: { code: 'owner_unavailable' } } });

    await user(server, writer.id, { expiresAt: null });
    await start();
    await later(0);
    await user(server, writer.id, { disabled: true });
    expect(look()).toMatchObject({ result: 'failed', errorCode: 'owner_unavailable' });

    await user(server, writer.id, { disabled: false });
    await start();
    await later(0);
    box.sent.length = 0;
    await send('DELETE', `/users/${writer.id}`);
    await later(0);
    expect(look()).toMatchObject({ result: 'failed', errorCode: 'owner_unavailable' });
    expect(sent()).toEqual([['level', 0]]);
    const { owner, revision, text } = (await send('GET', '/automations/auto')).body;
    expect(owner).toMatchObject({ name: 'writer', status: 'unavailable' });
    await send('PUT', '/automations/auto/content', { revision, text });
    expect((await start()).status).toBe(200);
  });

  it('stops driving what becomes too sensitive for them', async () => {
    const box = new FakeBox({ capabilities: [{ ...LEVEL, sensitivity: 'low', limits: { max: 80 }, linkLoss: 'stops', isAdjustable: true }] });
    box.stop = async () => 'confirmed';
    const { server, send, start, look } = await setUp([box]);
    const { id, cookie } = await signInAs(server, 'controller');
    expect((await send('PATCH', `/users/${id}`, { restrictions: { maxSensitivity: 'low' } })).status).toBe(200);
    const writer = browser(server, cookie);
    const text = 'actions: [{ set: fake_box.level, to: 20 }, { wait: 1h }]';
    expect((await writer('POST', '/automations', { name: 'Auto', text })).status).toBe(201);
    expect((await start()).status).toBe(200);
    await later(0);
    expect((await send('PUT', '/devices/fake_box/adjustments/level', { sensitivity: 'high' })).status).toBe(200);
    await later(0);
    expect(look()).toMatchObject({ running: false, result: 'failed', errorCode: 'sensitivity_too_high' });
    expect(box.sent.at(-1)).toMatchObject({ capability: 'level', value: 0 });
    expect((await start()).body.error.code).toBe('invalid_automation');
  });

  it('may be an access token, which its account never replaces', async () => {
    const { server, send, cookie, start, sent, look } = await setUp();
    vi.useRealTimers();
    const { body } = await send('POST', '/auth/tokens', {
      kind: 'api',
      name: 'editor',
      permissions: ['devices.view', 'devices.control', 'automations.manage'],
      restrictions: { ceilings: [{ device: 'fake_box', capability: 'level', max: 10 }] },
    });
    const token = withToken(server, body.token);
    const created = await token('POST', '/automations', { name: 'Auto', text: TEXT });
    expect(created).toMatchObject({ status: 201, body: { owner: { name: 'boss', token: 'editor' }, startRefusal: 'forbidden' } });
    expect((await token('POST', '/automations/auto/start', {})).status).toBe(403);
    await start();
    await vi.waitFor(() => expect(sent()).toEqual([['level', 10]]));
    const [{ id }] = (await browser(server, cookie)('GET', '/auth/tokens')).body;
    await send('DELETE', `/auth/tokens/${id}`);
    expect(look()).toMatchObject({ result: 'failed', errorCode: 'owner_unavailable' });
    expect(await start()).toMatchObject({ status: 409, body: { error: { code: 'owner_unavailable' } } });
  });

  it('is needed to start another one, too', async () => {
    const { server, send, add, start, look, log } = await setUp();
    const { cookie } = await signInAs(server, 'controller');
    await add('actions: [{ wait: 1h }]', { name: 'Private', starters: ['admin'] });
    await add('actions: [{ start_automation: private }, { wait: 1h }]', {}, browser(server, cookie));
    await start();
    await later(0);
    expect(look('private')).toMatchObject({ running: false });
    expect(log()).toEqual(['not_a_starter private']);
    expect((await send('GET', '/automations/private')).body.startRefusal).toBeNull();
  });
});

describe('what only a person may do', () => {
  const newPersonal = (isPersonOnly = true) => {
    const box = new FakeBox({ capabilities: [...DESCRIPTOR.capabilities!, { ...REARM, isPersonOnly }, { ...DOSE, isPersonOnly }] });
    box.stop = async () => 'confirmed';
    return box;
  };

  it('cannot be saved in an automation, by any action', async () => {
    const { send, sent } = await setUp([newPersonal()]);
    const actions = [
      '{ act: fake_box.rearm }',
      '{ act: fake_box.rearm, optional: true }',
      '{ set: fake_box.dose, to: 5 }',
      '{ set: fake_box.dose, to: 5, over: 10s }',
      '{ play: fake_box.dose, points: [{ at: 0s, value: 1 }, { at: 1s, value: 5 }] }',
      '{ end_pattern: fake_box.dose }',
      '{ repeat: 2, actions: [{ act: fake_box.rearm }] }',
    ];
    for (const action of actions) {
      const response = await send('POST', '/automations', { name: 'Auto', text: `actions: [${action}]` });
      expect(response, action).toMatchObject({ status: 400, body: { error: { code: 'invalid_automation' } } });
      expect(response.body.error.problems, action).toContainEqual(expect.objectContaining({ severity: 'error', code: 'person_only' }));
    }
    const script = 'uses: { drives: [fake_box.rearm] }\nscript: |\n  await act("fake_box.rearm");\n';
    expect((await send('POST', '/automation-check', { text: script })).body).toMatchObject({ valid: false, problems: [{ code: 'person_only', path: '/uses/drives/0' }] });
    expect(sent()).toEqual([]);
  });

  it('may still be looked at when it has a value', async () => {
    const { add } = await setUp([newPersonal()]);
    await add('triggers: [{ capability: fake_box.dose, above: 5 }]\nactions: [{ set: fake_box.light, to: true }]');
  });

  it('is refused at the start and during a run, once a new description says so', async () => {
    const box = newPersonal(false);
    const { add, start, look, sent } = await setUp([box]);
    await add('actions: [{ set: fake_box.light, to: true }, { wait: 10s }, { act: fake_box.rearm }]');
    expect((await start()).status).toBe(200);
    await later(1_000);
    box.handle.describe(newPersonal().descriptor);
    await later(10_000);
    expect(look()).toMatchObject({ running: false, result: 'failed', errorCode: 'person_only' });
    expect((await start()).status).toBe(409);
    expect(sent().filter(([key]) => key === 'rearm')).toEqual([]);
  });

  it('is refused to a run by the commands themselves', async () => {
    const box = newPersonal();
    const { server, userId } = await setUp([box]);
    const { auth } = server.accounts.openSession(server.accounts.getUser(userId));
    const origin = { id: 'auto', run: 'run' };
    const target = { device: 'fake_box', capability: 'dose' };
    const pattern = { points: [{ atMs: 0, value: 1 }, { atMs: 1_000, value: 5 }] };
    await expect(server.commands.execute(auth, { device: 'fake_box', capability: 'rearm' }, origin)).rejects.toMatchObject({ code: 'person_only' });
    await expect(server.commands.execute(auth, { ...target, value: 5 }, origin)).rejects.toMatchObject({ code: 'person_only' });
    await expect(server.commands.play(auth, { ...target, pattern }, origin)).rejects.toMatchObject({ code: 'person_only' });
    await expect(server.commands.endPattern(auth, target, origin)).rejects.toMatchObject({ code: 'person_only' });
    expect(box.sent).toEqual([]);
  });
});

describe('who may do what', () => {
  it('reads with devices.view, sees the text only to change it, and starts with a right of its own', async () => {
    const { server, add } = await setUp();
    await add('actions: [{ wait: 1h }]');
    const observer = browser(server, (await signInAs(server, 'viewer')).cookie);
    const { body } = await observer('GET', '/automations/auto');
    expect(body).toMatchObject({ name: 'Auto', text: null, content: null, problems: null, startRefusal: 'forbidden' });
    expect((await observer('GET', '/automations/auto/state')).status).toBe(200);
    for (const [method, path, payload] of [
      ['POST', '/automations', { name: 'X', text: '' }],
      ['POST', '/automation-check', { text: '' }],
      ['PATCH', '/automations/auto', { name: 'X' }],
      ['DELETE', '/automations/auto', undefined],
      ['POST', '/automations/auto/start', {}],
      ['POST', '/automations/auto/give-back', { device: 'a', capability: 'b' }],
      ['PUT', '/automations/auto/content', { revision: 'x', text: '' }],
    ] as const) {
      expect((await observer(method, path, payload)).status, `${method} ${path}`).toBe(403);
    }
  });

  it('tells nothing of the devices to someone who may start it without seeing them, and never opens to all by losing a role', async () => {
    const { add, send, server } = await setUp();
    const role = (await send('POST', '/roles', { name: 'Blind', permissions: ['automations.start'] })).body.id as string;
    const { id, cookie } = await signInAs(server, role, 'blind');
    const blind = browser(server, cookie);
    await add('actions: [{ set: fake_box.level, to: 20 }, { wait: 1h }]', { starters: [role] });
    expect(await blind('POST', '/automations/auto/start', {})).toMatchObject({ status: 200, body: {} });
    expect((await blind('POST', '/automations/auto/stop')).body).toEqual({});
    expect((await blind('GET', '/automations/auto/state')).status).toBe(403);
    server.accounts.deleteUser('system', id);
    server.accounts.deleteRole('system', role);
    expect((await send('GET', '/automations/auto')).body.starters).toEqual([]);
    expect((await send('POST', '/automations/auto/start', {})).body.error.code).toBe('not_a_starter');
  });

  it('answers unknown_automation and unknown_role', async () => {
    const { send } = await setUp();
    expect(await send('POST', '/automations/none/start', {})).toMatchObject({ status: 404, body: { error: { code: 'unknown_automation' } } });
    const body = { name: 'A', text: 'actions: [{ wait: 1s }]', starters: ['none'] };
    expect(await send('POST', '/automations', body)).toMatchObject({ status: 400, body: { error: { code: 'unknown_role', path: '/starters/0' } } });
  });
});

describe('a capability moved by hand', () => {
  const TEXT = 'actions: [{ repeat: forever, actions: [{ set: fake_box.level, to: 30 }, { set: fake_box.other, to: 30 }, { wait: 10s }] }]';

  it('is no longer written to, until given back', async () => {
    const { send, add, start, stop, command, sent, look, box, log } = await setUp();
    await add(TEXT);
    await start();
    await later(0);
    await command(12);
    expect(look()).toMatchObject({ 'taken.fake_box.level.kind': 'user', 'taken.fake_box.level.name': 'boss' });
    box.sent.length = 0;
    await later(20_000);
    expect(sent()).toEqual([['other', 30], ['other', 30]]);
    expect(log()).toEqual(['taken fake_box.level']);

    const give = () => send('POST', '/automations/auto/give-back', { device: 'fake_box', capability: 'level' });
    expect((await give()).status).toBe(200);
    expect(await give()).toMatchObject({ status: 409, body: { error: { code: 'not_taken' } } });
    await later(10_000);
    expect(sent()).toContainEqual(['level', 30]);
    expect(look()).not.toHaveProperty('taken.fake_box.level.kind');

    // A stop brings back what it drives, and leaves what was taken.
    await command(12);
    box.sent.length = 0;
    await stop();
    await later(0);
    expect(sent()).toEqual([['other', 0]]);
    expect((await give()).body.error.code).toBe('not_running');
    // Starting again starts afresh.
    await start();
    await later(0);
    expect(sent()).toContainEqual(['level', 30]);
  });

  it('counts whoever moves it: a token too, and through a pattern', async () => {
    const { server, send, add, start, look } = await setUp();
    vi.useRealTimers();
    const { body } = await send('POST', '/auth/tokens', { kind: 'api', name: 'phone', permissions: ['devices.control'] });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
    await add(TEXT);
    await start();
    await later(0);
    const token = withToken(server, body.token);
    await token('POST', '/devices/fake_box/patterns', { capability: 'level', pattern: { points: [{ atMs: 0, value: 1 }, { atMs: 1_000, value: 2 }] } });
    expect(look()).toMatchObject({ 'taken.fake_box.level.kind': 'token', 'taken.fake_box.level.name': 'phone' });
  });

  it('keeps the rhythm of what follows', async () => {
    const { add, start, command, look, sent } = await setUp();
    await add('actions: [{ set: fake_box.level, to: 50, over: 10s }, { set: fake_box.light, to: true }]');
    await start();
    await later(1_000);
    await command(5);
    expect(look()).toMatchObject({ 'lane.1.now.skipped': true });
    await later(8_900);
    expect(sent().at(-1)).toEqual(['level', 5]);
    await later(200);
    expect(sent().at(-1)).toEqual(['light', true]);
  });

  it('may be one that a pattern changes along: the pattern goes on without it', async () => {
    const { add, start, command, look, box } = await setUp();
    const frames: Record<string, number>[] = [];
    box.play = async ({ points }) => {
      frames.push(...points.map((point) => ({ value: point.value, ...point.with })));
      return 'confirmed';
    };
    await add('actions: [{ play: fake_box.fed, points: [{ at: 0s, value: 0, with: { pitch: 50 } }, { at: 10s, value: 50, with: { pitch: 50 } }] }]');
    await start();
    await later(5_000);
    expect(frames.at(-1)).toMatchObject({ pitch: 50 });
    await command(20, 'pitch');
    await later(500);
    expect(look()).toMatchObject({ running: true, 'taken.fake_box.pitch.kind': 'user' });
    expect(look()).not.toHaveProperty('taken.fake_box.fed.kind');
    expect(frames.at(-1)!.pitch).toBe(20);
    expect(frames.at(-1)!.value).toBeGreaterThan(24);
    expect(frames.at(-1)!.value).toBeLessThan(32);
  });
});

describe('two automations on one capability', () => {
  it('leave it to the last that writes, and both say so', async () => {
    const { send, add, start, stop, look, sent, box } = await setUp();
    await add('actions: [{ repeat: forever, actions: [{ set: fake_box.level, to: 30 }, { wait: 10s }] }]', { name: 'First' });
    await add('actions: [{ wait: 5s }, { set: fake_box.level, to: 50 }, { wait: 1h }]', { name: 'Second' });
    expect((await send('GET', '/automations/first')).body.drives).toEqual([
      { device: 'fake_box', capability: 'level', critical: false, leavesSafe: true, sharedWith: ['second'] },
    ]);
    await start('first');
    await start('second');
    await later(1_000);
    expect(look('first')).not.toHaveProperty('taken.fake_box.level.kind');
    await later(20_000);
    expect(look('first')).toMatchObject({ running: true, 'taken.fake_box.level.kind': 'automation', 'taken.fake_box.level.name': 'Second' });
    expect(look('second')).toMatchObject({ 'took.fake_box.level.name': 'First' });
    expect(sent()).toEqual([['level', 30], ['level', 50]]);
    box.sent.length = 0;
    await stop('first');
    await later(0);
    expect(sent()).toEqual([]);
  });
});

describe('the general stop', () => {
  it('ends every run, lets nothing start, and nothing resumes after it', async () => {
    const { send, add, start, look, sent, box } = await setUp();
    await add('triggers: [{ attribute: fake_box.battery, below: 20 }]\nactions: [{ set: fake_box.level, to: 30 }, { wait: 5s }, { set: fake_box.level, to: 40 }]');
    await start();
    await later(0);
    await send('POST', '/safety/stop');
    expect(look()).toMatchObject({ running: false, result: 'general_stop' });
    box.sent.length = 0;
    expect(await start()).toMatchObject({ status: 409, body: { error: { code: 'general_stop_active' } } });
    box.handle.report({ attributes: { battery: 10 } });
    await later(10_000);
    await send('POST', '/safety/release');
    await later(60_000);
    expect(sent()).toEqual([]);
    expect(look()).toMatchObject({ running: false, result: 'general_stop' });
    // Its triggers are still there.
    box.handle.report({ attributes: { battery: 50 } });
    await later(200);
    box.handle.report({ attributes: { battery: 10 } });
    await later(200);
    expect(look()).toMatchObject({ running: true, startedBy: 'trigger', startedByName: '/triggers/0' });
  });

  it('and a restart of the server resume nothing, and triggers are armed again', async () => {
    const box = newBox();
    const { server, add, start, sent } = await setUp([box]);
    await add('triggers: [{ capability: fake_box.light, is: true }]\nactions: [{ set: fake_box.level, to: 30 }, { wait: 1h }]');
    await start();
    await later(0);
    server.automations.shutDown();
    expect(server.automations.stateOf('auto')).toMatchObject({ result: 'server_stopping' });
    expect(await start()).toMatchObject({ status: 503 });

    // Another server on the same database.
    const again = newBox();
    useBoxes(again);
    const next = await startTestServer({ integrationsPath: FIXTURES, storage: server.storage });
    vi.useRealTimers();
    await vi.waitFor(() => expect(again.handle).toBeDefined());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
    again.handle.setAvailable({ capabilities: { light: false, level: 0 } });
    await later(5_000);
    expect(next.automations.stateOf('auto')).toMatchObject({ running: false, result: null });
    expect(sent()).toHaveLength(1);
    again.handle.report({ capabilities: { light: true } });
    await later(200);
    expect(next.automations.stateOf('auto')).toMatchObject({ running: true, startedBy: 'trigger' });
  });
});

describe('a trigger', () => {
  const armed = async (triggers: string, more = '') => {
    const all = await setUp();
    await all.add(`triggers: ${triggers}\n${more}\nactions: [{ wait: 30s }]`);
    return { ...all, isRunning: () => all.look().running };
  };

  it('fires when a value starts to suit, not while it does', async () => {
    const { box, isRunning, stop } = await armed('[{ attribute: fake_box.battery, below: 20 }]');
    const report = async (battery: number | null) => {
      box.handle.report({ attributes: { battery } });
      await later(1_100);
    };
    await report(30);
    expect(isRunning()).toBe(false);
    await report(15);
    expect(isRunning()).toBe(true);
    await stop();
    await report(10);
    expect(isRunning()).toBe(false);
    // Nobody knows what happened while the value was unknown.
    await report(30);
    await report(null);
    await report(10);
    expect(isRunning()).toBe(false);
  });

  it('fires at a time of day, on the days given, once', async () => {
    const { isRunning, look } = await setUpAt(new Date(2027, 0, 1, 21, 28, 30));
    await later(60_000);
    expect(isRunning()).toBe(false);
    await later(31_000);
    expect(isRunning()).toBe(true);
    const { run } = look();
    await later(50_000);
    expect(look().run).toBe(run);
    // Saturday is not among them.
    await later(86_400_000);
    expect(look().run).toBe(run);
    await later(6 * 86_400_000);
    expect(look().run).not.toBe(run);

    async function setUpAt(now: Date) {
      const all = await setUp();
      vi.setSystemTime(now);
      await all.add('triggers: [{ time: "21:30", days: [fri] }]\nactions: [{ wait: 1s }, { wait: 30s }]');
      return { ...all, isRunning: () => all.look().running };
    }
  });

  it('fires when a device goes and comes back', async () => {
    const { box, look, isRunning } = await armed('[{ device: fake_box, becomes: unavailable }, { device: fake_box, becomes: available }]');
    await later(5_000);
    box.handle.setUnavailable();
    await later(200);
    expect(look()).toMatchObject({ running: true, startedByName: '/triggers/0' });
    await later(31_000);
    expect(isRunning()).toBe(false);
    box.handle.setAvailable({});
    await later(200);
    expect(look()).toMatchObject({ running: true, startedByName: '/triggers/1' });
  });

  it('fires when another automation ends, but not because everything stopped', async () => {
    const { send, add, start, look } = await armed('[{ automation: other, ends: completed }]').catch(async () => {
      const all = await setUp();
      await all.add('actions: [{ wait: 5s }]', { name: 'Other' });
      await all.add('triggers: [{ automation: other, ends: completed }]\nactions: [{ wait: 1h }]');
      return all;
    });
    void add;
    await start('other');
    await send('POST', '/automations/other/stop');
    await later(2_000);
    expect(look().running).toBe(false);
    await start('other');
    await later(6_000);
    expect(look()).toMatchObject({ running: true, startedBy: 'trigger' });
  });

  it('needs the conditions, which do not hold back a person', async () => {
    const { box, isRunning, start } = await armed('[{ capability: fake_box.light, changes: true }]', 'conditions: [{ attribute: fake_box.battery, above: 60 }]');
    box.handle.report({ capabilities: { light: true } });
    await later(200);
    expect(isRunning()).toBe(false);
    await start();
    expect(isRunning()).toBe(true);
  });

  it('is ignored while it runs, or starts it again', async () => {
    const { box, look, add } = await armed('[{ capability: fake_box.light, changes: true }]');
    await add('when_running: restart\ntriggers: [{ capability: fake_box.light, changes: true }]\nactions: [{ wait: 30s }]', { name: 'Again' });
    box.handle.report({ capabilities: { light: true } });
    await later(2_000);
    const [first, again] = [look().run, look('again').run];
    box.handle.report({ capabilities: { light: false } });
    await later(200);
    expect(look().run).toBe(first);
    expect(look('again').run).not.toBe(again);
    expect(look('again').running).toBe(true);
  });

  it('does nothing once disabled, and starts from the present once enabled', async () => {
    const { box, isRunning, send, start } = await armed('[{ attribute: fake_box.battery, below: 20 }]');
    await start();
    await send('PATCH', '/automations/auto', { enabled: false });
    expect(isRunning()).toBe(false);
    expect(await start()).toMatchObject({ status: 409, body: { error: { code: 'automation_disabled' } } });
    box.handle.report({ attributes: { battery: 10 } });
    await later(2_000);
    await send('PATCH', '/automations/auto', { enabled: true });
    await later(2_000);
    expect(isRunning()).toBe(false);
  });

  it('moves nothing critical unless its author accepted that nobody confirms', async () => {
    const { send, add, start, look, log } = await setUp();
    const actions = 'actions: [{ set: fake_box.lock, to: true }, { wait: 1h }]';
    const triggers = 'triggers: [{ capability: fake_box.light, changes: true }]';
    expect((await send('POST', '/automation-check', { text: `${triggers}\n${actions}` })).body).toMatchObject({ valid: false, problems: [{ code: 'critical_unattended', path: '/triggers', line: 1 }] });
    expect((await send('POST', '/automation-check', { text: `allow_critical_unattended: true\n${triggers}\n${actions}` })).body).toMatchObject({ valid: true });
    expect((await send('POST', '/automation-check', { text: `${triggers}\nactions: [{ set: fake_box.lock, to: false }]` })).body).toMatchObject({ valid: true });
    await add(actions);
    expect((await send('GET', '/automations/auto')).body.confirm).toEqual([{ device: 'fake_box', capability: 'lock' }]);
    await add('actions: [{ start_automation: auto }, { wait: 1h }]', { name: 'Other' });
    await start('other');
    await later(0);
    expect(look().running).toBe(false);
    expect(log('other')).toEqual(['critical_unattended auto']);
    expect((await start()).status).toBe(200);
  });
});

describe('the content of an automation', () => {
  it('is checked against the devices', async () => {
    const { send } = await setUp();
    const problems = async (actions: string) => {
      const { body } = await send('POST', '/automation-check', { text: `actions:\n  - ${actions}` });
      return (body.problems as Problem[]).map(({ severity, code, path, line }) => [severity, code, path, line]);
    };
    expect(await problems('{ set: none.level, to: 1 }')).toEqual([['error', 'unknown_device', '/actions/0/set', 2]]);
    expect(await problems('{ set: fake_box.none, to: 1 }')).toEqual([['error', 'unknown_capability', '/actions/0/set', 2]]);
    expect(await problems('{ set: fake_box.level, to: 101 }')).toEqual([['error', 'value_out_of_range', '/actions/0/to', 2], ['warning', 'limited', '/actions/0/to', 2]]);
    expect(await problems('{ set: fake_box.level, to: 90 }')).toEqual([['warning', 'limited', '/actions/0/to', 2]]);
    expect(await problems('{ set: fake_box.level, to: true }')).toEqual([['error', 'invalid_value', '/actions/0/to', 2]]);
    expect(await problems('{ set: fake_box.light, to: { between: [0, 1] } }')).toEqual([['error', 'invalid_value', '/actions/0/to', 2]]);
    expect(await problems('{ set: fake_box.light, to: true, over: 1s }')).toEqual([['error', 'not_playable', '/actions/0/over', 2]]);
    expect(await problems('{ act: fake_box.light }')).toEqual([['error', 'invalid_value', '/actions/0/act', 2]]);
    expect(await problems('{ wait_until: { attribute: fake_box.none, above: 1 } }')).toEqual([['error', 'unknown_attribute', '/actions/0/wait_until/attribute', 2]]);
    expect(await problems('{ wait_until: { attribute: fake_box.battery, is: full } }')).toEqual([['error', 'invalid_value', '/actions/0/wait_until/is', 2]]);
    expect(await problems('{ play: fake_box.fed, points: [{ at: 0s, value: 1, with: { level: 1 } }, { at: 1s, value: 1, with: { level: 1 } }] }')).toEqual([['error', 'invalid_pattern', '/actions/0/points', 2]]);
    expect(await problems('{ start_automation: none }')).toEqual([['error', 'unknown_automation', '/actions/0/start_automation', 2]]);
  });

  it('comes as text or as data, and keeps the text as it was written', async () => {
    const { send, add } = await setUp();
    const text = '# Mine\nactions:\n  - wait: 5s   # a bit\n';
    const { revision } = await add(text);
    const { body } = await send('GET', '/automations/auto');
    expect(body).toMatchObject({ text, content: { actions: [{ wait: '5s' }] }, problems: [], kind: 'rules' });
    const after = await send('PUT', '/automations/auto/content', { revision, content: { actions: [{ wait: '6s' }, { wait: '7s' }] } });
    expect(after.body.text).toBe('# Mine\nactions:\n  - wait: 6s # a bit\n  - wait: 7s\n');
    const checked = await send('POST', '/automation-check', { content: { actions: [{ wait: 5 }] } });
    expect(checked.body).toMatchObject({ valid: false, text: null, problems: [{ path: '/actions/0/wait', line: null }] });
    const typed = '# Theirs\nactions:\n  - wait: 1s # not saved\n';
    const onto = await send('POST', '/automation-check', { automation: 'auto', base: typed, content: { actions: [{ wait: '2s' }] } });
    expect(onto.body).toMatchObject({ valid: true, text: '# Theirs\nactions:\n  - wait: 2s # not saved\n' });
    expect((await send('GET', '/automations/auto')).body.text).toBe(after.body.text);
    expect((await send('POST', '/automation-check', { text, content: {} })).status).toBe(400);
    expect((await send('POST', '/automation-check', {})).status).toBe(400);
  });

  it('stops what runs when it is saved or deleted', async () => {
    const { send, add, start, look, sent } = await setUp();
    const { revision } = await add('actions: [{ set: fake_box.level, to: 30 }, { wait: 1h }]');
    await start();
    await later(0);
    expect(await send('POST', '/automations/auto/start', { revision: 'old' })).toMatchObject({ status: 409, body: { error: { code: 'content_changed' } } });
    await send('PUT', '/automations/auto/content', { revision, text: 'actions: [{ wait: 1h }]' });
    await later(0);
    expect(look()).toMatchObject({ running: false, result: 'stopped' });
    expect(sent()).toEqual([['level', 30], ['level', 0]]);
    await start();
    expect((await send('DELETE', '/automations/auto')).status).toBe(204);
    expect((await send('GET', '/automations')).body).toEqual([]);
  });

  it('is limited in number, and so are runs', async () => {
    const { add, start, send } = await setUp();
    for (let index = 0; index < 100; index += 1) await add('actions: [{ wait: 1h }]');
    expect(await send('POST', '/automations', { name: 'More', text: 'actions: [{ wait: 1h }]' })).toMatchObject({ status: 409, body: { error: { code: 'too_many_automations' } } });
    await start();
    for (let index = 2; index <= 20; index += 1) expect((await start(`auto_${index}`)).status).toBe(200);
    expect(await start('auto_21')).toMatchObject({ status: 409, body: { error: { code: 'too_many_runs' } } });
  });
});

describe('the live topics', () => {
  it('tell the list to each one as they may use it, and the timeline of each', async () => {
    const { server, add, start } = await setUp();
    vi.useRealTimers();
    await add('actions: [{ wait: 1h }]', { starters: ['admin'] });
    await server.app.listen({ port: 0, host: '127.0.0.1' });
    const client = await connect(server, { cookie: (await signInAs(server, 'controller')).cookie });
    client.send({ type: 'subscribe', topic: 'automations' });
    await client.next();
    expect(await client.next()).toMatchObject({ type: 'snapshot', state: { 'auto.name': 'Auto', 'auto.running': false, 'auto.startRefusal': 'not_a_starter' } });
    client.send({ type: 'subscribe', topic: 'automation/auto' });
    await client.next();
    expect(await client.next()).toMatchObject({ type: 'snapshot', state: { running: false } });
    await start();
    const patches = [await client.next(), await client.next()];
    expect(patches).toContainEqual(expect.objectContaining({ topic: 'automations', changes: { 'auto.running': true } }));
    expect(patches.find(({ topic }) => topic === 'automation/auto')).toMatchObject({ changes: { running: true, 'lane.1.now.kind': 'wait', 'lane.1.now.durationMs': 3_600_000 } });
  });
});

describe('a database made before automations', () => {
  it('gives the right to start them to the provided roles that could change them, and keeps what is saved', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'nexum-test-'));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    const path = join(folder, 'nexum.db');
    const db = new DatabaseSync(path);
    migrate(db, MIGRATIONS.filter(({ version }) => version <= 7));
    db.exec(`
      INSERT INTO users (id, username, display_name, role_id, password_hash, created_at) VALUES ('u', 'sam', 'Sam', 'controller', '', 1);
      INSERT INTO roles (id, name) VALUES ('mine', 'Mine');
      INSERT INTO role_permissions (role_id, permission) VALUES ('mine', 'automations.manage');
    `);
    db.close();

    const open = async () => {
      const storage = openSqliteStorage(path);
      const server = await startTestServer({ storage });
      const { secret } = server.accounts.openSession(server.accounts.getUser('u'));
      const close = async () => {
        await server.app.close();
        storage.close();
      };
      return { server, sam: browser(server, `nexum_session=${secret}`), close };
    };
    const first = await open();
    const holders = first.server.accounts.listRoles().filter(({ permissions }) => permissions.has('automations.start'));
    expect(holders.map(({ id }) => id).sort()).toEqual(['admin', 'controller']);
    const text = '# Kept\nactions: [{ wait: 1h }]\n';
    const created = await first.sam('POST', '/automations', { name: 'Évening', text, icon: 'moon', starters: ['mine', 'controller'] });
    expect(created).toMatchObject({ status: 201, body: { id: 'evening' } });
    await first.sam('POST', '/automations/evening/start', {});
    await first.close();

    const second = await open();
    const { body } = await second.sam('GET', '/automations/evening');
    expect(body).toEqual({ ...created.body, starters: ['controller', 'mine'] });
    second.server.accounts.deleteRole('system', 'mine');
    expect((await second.sam('GET', '/automations/evening')).body.starters).toEqual(['controller']);
    await second.close();
  });
});
