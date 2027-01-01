import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { Permission } from '../src/access/permissions.ts';
import type { HistoryPoints, HistorySeries, HistorySettings, LogLine, Role } from '../src/api/types.ts';
import type { ServerOptions } from '../src/server.ts';
import { MIGRATIONS } from '../src/storage/migrations.ts';
import { migrate } from '../src/storage/sqlite.ts';
import { DESCRIPTOR, FakeBox, FIXTURES, startWithBoxes, useBoxes } from './fake-integration.ts';
import { API_PERMISSIONS, browser, connect, PASSWORD, signInAs, startTestServer, withToken, type TestServer } from './helpers.ts';

function makePath(): string {
  const folder = mkdtempSync(join(tmpdir(), 'nexum-history-'));
  // Windows only lets go of the file once the thread has ended.
  onTestFinished(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  return join(folder, 'history.db');
}

async function setUp({ path = makePath(), box = new FakeBox(), ...options }: { path?: string; box?: FakeBox } & Partial<ServerOptions> = {}) {
  const started = await startWithBoxes([box], { history: { path }, ...options });
  const { send } = started;
  box.handle.setAvailable({ attributes: { battery: 50 }, capabilities: { level: 0, light: false } });
  const lines = async (query = '') => {
    const { status, body } = await send('GET', `/log${query}`);
    if (status !== 200) throw new Error(JSON.stringify(body));
    return body.lines as LogLine[];
  };
  return {
    ...started,
    path,
    box,
    lines,
    /** From the first. */
    told: async (query = '') => (await lines(query)).reverse().map(({ kind, outcome, code, count }) => [kind, outcome, code, count]),
    series: async (device = 'fake_box') => (await send('GET', `/history/series?device=${device}`)).body as HistorySeries[],
    points: async (key = 'level', source = 'capability', more = '') =>
      (await send('GET', `/history/points?device=fake_box&source=${source}&key=${key}${more}`)).body as HistoryPoints,
    settings: async () => (await send('GET', '/history/settings')).body as HistorySettings,
  };
}

/** Someone with a role made of these permissions. */
async function someone({ server, send }: Awaited<ReturnType<typeof setUp>>, username: string, permissions: Permission[], restrictions?: object) {
  const role = (await send('POST', '/roles', { name: username, permissions })).body.id as string;
  const created = await send('POST', '/users', { username, role, password: PASSWORD, ...(restrictions && { restrictions }) });
  expect(created.status).toBe(201);
  const { cookie } = await browser(server)('POST', '/auth/login', { username, password: PASSWORD });
  return { send: browser(server, cookie), cookie: cookie!, id: created.body.id as string };
}

async function tokenOf(server: TestServer, send: ReturnType<typeof browser>, permissions: Permission[] = API_PERMISSIONS) {
  const { status, body } = await send('POST', '/auth/tokens', { kind: 'api', name: 'Script', permissions });
  expect(status).toBe(201);
  return withToken(server, body.token);
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('the log', () => {
  it('tells of commands, who sent them, and what became of them', async () => {
    const { command, lines, box, userId } = await setUp();
    await command(10);
    await command(95);
    await command(20);
    box.answer = () => Promise.reject(new Error('no'));
    await command(true, 'light');
    await command(1, 'nothing');
    const [unknown, failed, sent] = await lines();
    expect(sent).toMatchObject({
      kind: 'command', outcome: 'limited', deviceId: 'fake_box', deviceName: 'Fake box', capability: 'level', capabilityName: 'Level',
      first: 10, last: 20, lowest: 10, highest: 80, count: 3, limitedCount: 1, requested: 95, by: 'account', accountId: userId, accountName: 'boss', growing: true,
    });
    expect(failed).toMatchObject({ outcome: 'failed', code: 'delivery_failed', failedCount: 1, first: true, last: true, lowest: null });
    expect(unknown).toMatchObject({ outcome: 'refused', code: 'unknown_capability', capability: 'nothing', capabilityName: null });
  });

  it('tells of patterns, with the values they go through once limited', async () => {
    const box = new FakeBox({ capabilities: [{ ...DESCRIPTOR.capabilities![0]!, pattern: { stepMs: 100, pointsPerFrame: 1 } } as never] });
    box.play = async () => 'confirmed';
    const { send, lines } = await setUp({ box });
    const pattern = { points: [{ atMs: 0, value: 5 }, { atMs: 1_000, value: 95 }], loop: true };
    expect((await send('POST', '/devices/fake_box/patterns', { capability: 'level', pattern })).status).toBe(200);
    await send('DELETE', '/devices/fake_box/patterns/level');
    const [end, played] = await lines();
    expect(played).toMatchObject({ kind: 'pattern', outcome: 'limited', first: 5, last: 80, lowest: 5, highest: 80, patternPoints: 2, patternLoop: true });
    expect(end).toMatchObject({ kind: 'pattern_end', outcome: 'accepted' });
  });

  it('tells of tokens, of those who may not, and of what a general stop refuses, without a line for the stop', async () => {
    const started = await setUp();
    const { server, send, lines, told, command } = started;
    const token = await tokenOf(server, send);
    await token('POST', '/devices/fake_box/commands', { capability: 'level', value: 5 });
    expect((await lines())[0]).toMatchObject({ by: 'token', tokenName: 'Script', accountName: 'boss' });
    const viewer = browser(server, (await signInAs(server, 'viewer')).cookie);
    expect((await viewer('POST', '/devices/fake_box/commands', { capability: 'level', value: 5 })).status).toBe(403);
    expect((await lines())[0]).toMatchObject({ outcome: 'refused', code: 'forbidden', accountName: 'viewer', deviceName: 'Fake box' });
    await send('POST', '/safety/stop');
    await command(3);
    expect(await told()).toEqual([
      ['command', 'accepted', null, 1],
      ['command', 'refused', 'forbidden', 1],
      ['command', 'refused', 'general_stop_active', 1],
    ]);
  });

  it('tells of the life of automations', async () => {
    const { send, lines, command, server } = await setUp();
    const add = (name: string, text: string) => send('POST', '/automations', { name, text });
    await add('Long', 'actions: [{ set: fake_box.level, to: 5 }, { wait: 1h }]');
    await add('Bad', 'actions: [{ set: fake_box.light, to: true }]');
    await send('POST', '/automations/long/start', {});
    await pause(20);
    await command(7);
    await send('POST', '/automations/long/give-back', { device: 'fake_box', capability: 'level' });
    await send('POST', '/automations/long/stop');
    await send('POST', '/automations/long/start', {});
    await send('POST', '/safety/stop');
    const life = (await lines('?automation=long')).reverse();
    expect(life.map(({ kind, outcome, by }) => [kind, outcome, by])).toEqual([
      ['automation_started', null, 'account'],
      ['command', 'accepted', 'automation'],
      ['automation_taken', null, 'account'],
      ['automation_given_back', null, 'account'],
      ['automation_ended', 'stopped', 'account'],
      ['automation_started', null, 'account'],
      ['command', 'accepted', 'automation'],
      ['automation_ended', 'general_stop', null],
    ]);
    expect(life[1]).toMatchObject({ byAutomationId: 'long', byAutomationName: 'Long', accountName: 'boss', run: life[0]!.run });
    expect(life[2]).toMatchObject({ deviceName: 'Fake box', capability: 'level', accountName: 'boss' });
    await send('POST', '/safety/release');
    await send('POST', '/automations/long/start', {});
    await send('DELETE', '/automations/long');
    expect((await lines('?kind=automation_ended'))[0]).toMatchObject({ outcome: 'stopped', code: 'automation_deleted', by: 'account', automationName: 'Long' });
    expect(server.automations.has('long')).toBe(false);
  });

  it('is read by pages and filters, whether or not it is in the file yet', async () => {
    const { command, send, lines } = await setUp();
    for (let index = 0; index < 12; index += 1) await command(index, index % 2 ? 'level' : `none-${index}`);
    await command(true, 'light');
    // What is unknown is one line.
    expect((await lines()).map(({ capability }) => capability)).toEqual(['light', 'level', 'none-0']);
    const first = (await send('GET', '/log?limit=2')).body;
    expect(first.lines).toHaveLength(2);
    const second = (await send('GET', `/log?limit=2&before=${first.next}`)).body;
    expect(second).toMatchObject({ lines: [{ capability: 'none-0' }], next: null });
    expect(await lines('?outcome=refused&outcome=failed')).toHaveLength(1);
    expect(await lines('?capability=light&device=fake_box&kind=command')).toHaveLength(1);
    expect(await lines(`?from=${new Date(Date.now() + 60_000).toISOString()}`)).toEqual([]);
    expect(await lines(`?to=${new Date(Date.now() - 60_000).toISOString()}`)).toEqual([]);
  });

  it('is there after a restart', async () => {
    const { command, path, server, lines } = await setUp();
    await command(12);
    const [before] = await lines();
    await server.app.close();
    const again = await setUp({ path });
    expect(await again.lines()).toEqual([{ ...before, growing: false }]);
    await again.command(13);
    expect((await again.lines()).map(({ id }) => id)).toEqual([before!.id + 1, before!.id]);
  });
});

describe('the curves', () => {
  it('follow capabilities as they were applied, and the safe value of a general stop', async () => {
    const { command, send, points, series } = await setUp();
    await command(95);
    expect((await points()).points.at(-1)).toMatchObject({ highest: 80, last: 80 });
    await send('POST', '/safety/stop');
    const { points: found, series: info } = await points();
    expect(found.at(-1)).toMatchObject({ highest: 80, last: 0 });
    expect(info).toEqual({ device: 'fake_box', source: 'capability', key: 'level', name: 'Level', kind: 'level', unit: null, min: 0, max: 100 });
    expect((await series()).map(({ source, key }) => `${source} ${key}`)).toEqual(['attribute battery', 'capability level', 'capability light']);
  });

  it('never make a device work: what is only read while someone looks is only recorded then', async () => {
    const box = new FakeBox();
    let watching = 0;
    box.watch = () => {
      watching += 1;
      box.handle.report({ attributes: { battery: 60 } });
      return () => void (watching -= 1);
    };
    const { points, server } = await setUp({ box });
    expect(watching).toBe(0);
    expect((await points('battery', 'attribute')).points.at(-1)).toMatchObject({ highest: 50, last: null });
    const { unsubscribe } = server.state.subscribe('device/fake_box', () => {});
    expect(watching).toBe(1);
    expect((await points('battery', 'attribute')).points.at(-1)).toMatchObject({ highest: 60, last: 60 });
    unsubscribe();
    expect(watching).toBe(0);
    expect((await points('battery', 'attribute')).points.at(-1)).toMatchObject({ last: null });
  });

  it('stop when the device cannot be reached, and go away with it while its lines stay', async () => {
    const { command, box, points, series, send, entry, lines, path, server } = await setUp();
    await command(30);
    box.handle.setUnavailable();
    expect((await points()).points.at(-1)).toMatchObject({ highest: 30, last: null });
    expect((await send('DELETE', `/entries/${entry.id}`)).status).toBe(204);
    expect(await series()).toEqual([]);
    expect(await send('GET', '/history/points?device=fake_box&source=capability&key=level')).toMatchObject({ status: 404, body: { error: { code: 'unknown_series' } } });
    expect(await lines()).toMatchObject([{ deviceName: 'Fake box' }]);
    await server.app.close();
    const db = new DatabaseSync(path);
    expect(db.prepare('SELECT count(*) AS n FROM series').get()).toEqual({ n: 0 });
    db.close();
  });

  it('are read between two times, within the number asked for', async () => {
    const { command, send, points } = await setUp();
    await command(30);
    const few = await points('level', 'capability', '&points=10');
    expect(few.points.length).toBeLessThanOrEqual(10);
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const get = (more: string) => send('GET', `/history/points?device=fake_box&source=capability&key=level${more}`);
    for (const bad of [`&from=${at(0)}&to=${at(-1000)}`, '&points=9', '&points=2001', `&from=${at(1000)}`]) {
      expect(await get(bad)).toMatchObject({ status: 400, body: { error: { code: 'invalid_range' } } });
    }
    expect((await get(`&from=1970-01-01T00:00:00Z&to=9999-01-01T00:00:00Z&points=2000`)).body.points.length).toBeLessThanOrEqual(2_000);
  });
});

describe('rights', () => {
  const READS = ['/log', '/history/series?device=fake_box', '/history/points?device=fake_box&source=capability&key=level', '/history/settings'];

  it('are those of the administrator at first', async () => {
    const started = await setUp();
    await started.command(1);
    const { server } = started;
    for (const role of ['controller', 'viewer']) {
      const { cookie } = await signInAs(server, role);
      const send = browser(server, cookie);
      for (const path of READS) expect(await send('GET', path), path).toMatchObject({ status: 403, body: { error: { code: 'forbidden' } } });
      expect((await send('PATCH', '/history/settings', { days: 7 })).status).toBe(403);
      expect((await send('POST', '/history/erase', { everything: true })).status).toBe(403);
    }
    for (const path of READS) expect((await started.send('GET', path)).status, path).toBe(200);
    expect((await browser(server)('GET', '/log')).status).toBe(401);
  });

  it('let whoever may read read everything, and change nothing', async () => {
    const started = await setUp();
    await started.command(1);
    const reader = await someone(started, 'reader', ['history.view'], { devices: [] });
    for (const path of READS) expect((await reader.send('GET', path)).status, path).toBe(200);
    expect((await reader.send('GET', '/log')).body.lines).toHaveLength(1);
    expect((await reader.send('PATCH', '/history/settings', { recording: false })).status).toBe(403);
    expect((await reader.send('POST', '/history/erase', { everything: true })).status).toBe(403);
    // Both are needed: answers tell something of what is recorded.
    const blind = await someone(started, 'blind', ['history.manage']);
    expect((await blind.send('POST', '/history/erase', { everything: true })).status).toBe(403);
    expect((await blind.send('PATCH', '/history/settings', { days: 7 })).status).toBe(403);
  });

  it('are never given by someone who does not hold them', async () => {
    const started = await setUp();
    const chief = await someone(started, 'chief', ['users.manage', 'devices.view']);
    for (const permission of ['history.view', 'history.manage']) {
      expect((await chief.send('POST', '/roles', { name: permission, permissions: [permission] })).status).toBe(403);
    }
  });

  it('let a token read when it was given that, and never change or erase, even that of an administrator', async () => {
    const { server, send } = await setUp();
    const given = await tokenOf(server, send, ['history.view']);
    for (const path of READS.slice(0, 2)) expect((await given('GET', path)).status).toBe(200);
    const other = await tokenOf(server, send, ['devices.view']);
    expect((await other('GET', '/log')).status).toBe(403);
    const full = await tokenOf(server, send);
    const asked = await tokenOf(server, send, ['history.view', 'history.manage']);
    for (const token of [given, full, asked]) {
      expect(await token('POST', '/history/erase', { everything: true })).toMatchObject({ status: 403, body: { error: { code: 'token_not_allowed' } } });
      expect(await token('PATCH', '/history/settings', { recording: false })).toMatchObject({ status: 403, body: { error: { code: 'token_not_allowed' } } });
    }
  });

  it('come with the update to administrators only', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db, MIGRATIONS.filter(({ version }) => version <= 9));
    db.exec(`INSERT INTO roles (id, name) VALUES ('own', 'Own'); INSERT INTO role_permissions VALUES ('own', 'system.manage')`);
    migrate(db, MIGRATIONS);
    const rows = db.prepare(`SELECT role_id, permission FROM role_permissions WHERE permission LIKE 'history.%' ORDER BY permission`).all();
    expect(rows).toMatchObject([{ role_id: 'admin', permission: 'history.manage' }, { role_id: 'admin', permission: 'history.view' }]);
    db.close();
  });
});

describe('what is asked for', () => {
  it('is checked and bounded', async () => {
    const { send, command } = await setUp();
    await command(1);
    const bad = [
      '/log?limit=0', '/log?limit=201', '/log?limit=9999', '/log?limit=-1', '/log?limit=1e2', '/log?before=x', '/log?before=0', '/log?kind=other', '/log?outcome=1',
      '/log?from=yesterday', '/log?from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z', '/log?nothing=1', '/log?device=', `/log?device=${'x'.repeat(201)}`,
      '/history/series', '/history/points?device=fake_box&source=other&key=level', '/history/points?device=fake_box&key=level',
      '/log?device=a&device=b', '/log?from=2026-12-31T23:59:60Z',
    ];
    for (const path of bad) expect((await send('GET', path)).status, path).toBe(400);
    for (const text of [`' OR 1=1 --`, `x'; DROP TABLE lines; --`]) {
      for (const field of ['device', 'capability', 'account', 'token', 'automation', 'run']) {
        expect((await send('GET', `/log?${field}=${encodeURIComponent(text)}`)).body).toEqual({ lines: [], next: null });
      }
      expect((await send('GET', `/history/series?device=${encodeURIComponent(text)}`)).body).toEqual([]);
    }
    expect((await send('GET', '/log')).body.lines).toHaveLength(1);
    for (const body of [{}, { days: 31 }, { days: '30' }, { recording: 1 }, { other: true }]) {
      expect((await send('PATCH', '/history/settings', body)).status, JSON.stringify(body)).toBe(400);
    }
    for (const body of [{}, { everything: false }, { everything: true, device: 'x' }, { before: 'x' }, { before: '2026-12-31T23:59:60Z' }, { device: '' }]) {
      expect((await send('POST', '/history/erase', body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('gives names back as they are', async () => {
    const { send, command, lines } = await setUp();
    const name = `<img src=x onerror=alert(1)> "'; --`;
    expect((await send('PATCH', '/devices/fake_box', { name })).status).toBe(200);
    await command(1);
    expect((await lines())[0]!.deviceName).toBe(name);
  });
});

describe('settings', () => {
  it('say what is kept, and how it goes', async () => {
    const { settings, command, server, path } = await setUp();
    expect(await settings()).toMatchObject({ recording: true, days: 30, problem: null, maxBytes: 200 * 1024 * 1024 });
    await command(1);
    await server.app.close();
    const again = await setUp({ path });
    const status = await again.settings();
    expect(status.bytes).toBeGreaterThan(4_096);
    expect(Date.parse(status.oldestLineAt!)).toBeLessThanOrEqual(Date.now());
  });

  it('turn recording off at once, and on again from the present values', async () => {
    const { send, command, lines, points, settings, path } = await setUp();
    await command(10);
    expect(await send('PATCH', '/history/settings', { recording: false })).toMatchObject({ status: 200, body: { recording: false, days: 30 } });
    const db = new DatabaseSync(path, { readOnly: true });
    onTestFinished(() => db.close());
    const count = () => db.prepare('SELECT (SELECT count(*) FROM lines) AS lines, (SELECT count(*) FROM fine) AS points, (SELECT max(id) FROM lines) AS id').get();
    const before = count();
    expect(before).toMatchObject({ lines: 1 });
    await command(20);
    await command(1, 'nothing');
    await pause(1_200);
    expect(count()).toEqual(before);
    expect(await lines()).toMatchObject([{ last: 10, growing: false }]);
    expect((await points()).points.at(-1)!.last).toBeNull();
    expect(await settings()).toMatchObject({ recording: false, problem: null });
    await send('PATCH', '/history/settings', { recording: true });
    expect((await points()).points.at(-1)!.last).toBe(20);
    await command(30);
    expect((await lines()).map(({ last }) => last)).toEqual([30, 10]);
  });
});

describe('erasing', () => {
  it('removes everything, what is old, or what is about a device, and recording goes on', async () => {
    const { send, command, lines, points } = await setUp();
    await command(10);
    const erase = async (body: object) => {
      const answer = await send('POST', '/history/erase', body);
      expect(answer.status).toBe(200);
      return answer.body as { lines: number; points: number };
    };
    expect(await erase({ before: new Date(Date.now() - 60_000).toISOString() })).toEqual({ lines: 0, points: 0 });
    expect(await lines()).toHaveLength(1);
    expect(await erase({ device: 'other' })).toEqual({ lines: 0, points: 0 });
    expect(await erase({ device: 'fake_box' })).toEqual({ lines: 1, points: 3 });
    expect(await lines()).toEqual([]);
    // The present value is known, and where the curve starts again.
    expect((await points()).points).toMatchObject([{ lowest: null, last: null }, { lowest: 10, last: 10 }]);
    await command(11);
    expect(await lines()).toMatchObject([{ first: 11, count: 1 }]);
    expect((await erase({ everything: true })).lines).toBe(1);
    expect(await lines()).toEqual([]);
    await command(12);
    expect(await lines()).toMatchObject([{ first: 12, count: 1 }]);
  });
});

describe('a file that does not work', () => {
  async function expectDevicesWork({ command, send }: Awaited<ReturnType<typeof setUp>>) {
    expect((await command(10)).status).toBe(200);
    await send('POST', '/automations', { name: 'Auto', text: 'actions: [{ set: fake_box.light, to: true }]' });
    expect((await send('POST', '/automations/auto/start', {})).status).toBe(200);
    expect((await send('POST', '/safety/stop')).status).toBe(200);
    expect((await send('POST', '/safety/release')).status).toBe(200);
  }

  it('is told when damaged, prevents nothing, and is made again by erasing everything', async () => {
    const path = makePath();
    writeFileSync(path, 'no database at all, but long enough to look like one. '.repeat(200));
    const started = await setUp({ path });
    const { settings, send, lines, command, points } = started;
    expect(await settings()).toMatchObject({ problem: 'damaged', recording: true, bytes: null });
    await expectDevicesWork(started);
    expect(await send('GET', '/log')).toMatchObject({ status: 503, body: { error: { code: 'history_unavailable' } } });
    expect((await send('GET', '/history/points?device=fake_box&source=capability&key=level')).status).toBe(503);
    expect((await send('POST', '/history/erase', { device: 'fake_box' })).status).toBe(503);
    await command(25);
    expect((await send('POST', '/history/erase', { everything: true })).status).toBe(200);
    expect(await settings()).toMatchObject({ problem: null });
    expect((await points()).points.at(-1)!.last).toBe(25);
    await command(26);
    expect(await lines()).toMatchObject([{ last: 26 }]);
  });

  it('is told when it cannot be written, and prevents nothing', async () => {
    const path = makePath();
    mkdirSync(path);
    const started = await setUp({ path });
    expect(await started.settings()).toMatchObject({ problem: 'not_writable' });
    await expectDevicesWork(started);
  });

  it('may become so while the server runs', async () => {
    const started = await setUp();
    const { settings, path, command, lines } = started;
    await command(1);
    await settings();
    const db = new DatabaseSync(path);
    db.exec('DROP TABLE lines');
    db.close();
    await expect(lines()).rejects.toThrow('history_unavailable');
    expect(await settings()).toMatchObject({ problem: 'damaged' });
    await expectDevicesWork(started);
  });

  it('is not needed: a server without one says so', async () => {
    const box = new FakeBox();
    useBoxes(box);
    const server = await startTestServer({ integrationsPath: FIXTURES });
    const { cookie } = await signInAs(server, 'admin');
    const send = browser(server, cookie);
    expect((await send('GET', '/history/settings')).body).toMatchObject({ problem: 'unavailable', bytes: null });
    expect((await send('GET', '/log')).status).toBe(503);
    expect((await send('POST', '/history/erase', { everything: true })).status).toBe(503);
  });
});

describe('the topic', () => {
  it('gives the last lines, then only what changes', async () => {
    const started = await setUp();
    const { server, cookie, command, send, lines } = started;
    await command(10);
    await lines();
    await server.app.listen({ host: '127.0.0.1', port: 0 });
    const client = await connect(server, { cookie: cookie.split(';')[0]! });
    client.send({ type: 'subscribe', topic: 'log' });
    const take = async (wanted: (state: Record<string, unknown>) => boolean) => {
      for (;;) {
        const message = await client.next();
        if (message.topic !== 'log') continue;
        const state = (message.state ?? message.changes) as Record<string, unknown>;
        if (wanted(state) || (message.removed as string[] | undefined)?.length) return { state, removed: message.removed as string[] | undefined };
      }
    };
    const { state } = await take((values) => 'recording' in values);
    const [{ id }] = (await lines()) as [LogLine];
    expect(state).toMatchObject({ recording: true, problem: null, revision: 0, [`line.${id}.kind`]: 'command', [`line.${id}.last`]: 10, [`line.${id}.growing`]: true, [`line.${id}.deviceName`]: 'Fake box' });
    expect(state).not.toHaveProperty(`line.${id}.code`);
    await command(12);
    const { state: grown } = await take((values) => `line.${id}.last` in values);
    expect(Object.keys(grown).sort()).toEqual([`line.${id}.count`, `line.${id}.highest`, `line.${id}.last`, `line.${id}.until`]);
    await send('POST', '/history/erase', { everything: true });
    const erased = await take((values) => 'revision' in values);
    expect(erased.state.revision).toBe(1);
    expect(erased.removed).toContain(`line.${id}.kind`);
  });

  it('is refused to whoever may not read, and closed when the right is lost', async () => {
    const started = await setUp();
    const { server, send } = started;
    await server.app.listen({ host: '127.0.0.1', port: 0 });
    const viewer = await connect(server, { cookie: (await signInAs(server, 'viewer')).cookie });
    viewer.send({ type: 'subscribe', topic: 'log' });
    let message = await viewer.next();
    while (message.type !== 'result') message = await viewer.next();
    expect(message).toMatchObject({ ok: false, error: { code: 'forbidden' } });

    const reader = await someone(started, 'reader', ['history.view', 'devices.view']);
    const client = await connect(server, { cookie: reader.cookie });
    client.send({ type: 'subscribe', topic: 'log' });
    do message = await client.next();
    while (message.topic !== 'log');
    const role = ((await send('GET', '/roles')).body as Role[]).find(({ name }) => name === 'reader')!;
    await send('PATCH', `/roles/${role.id}`, { permissions: ['devices.view'] });
    do message = await client.next();
    while (message.topic !== 'log');
    expect(message).toEqual({ type: 'closed', topic: 'log' });
  });
});

describe('storage of the settings', () => {
  it('stays in the main database', async () => {
    const { server, send } = await setUp();
    await send('PATCH', '/history/settings', { days: 90 });
    expect(server.storage.settings.get('history')).toEqual({ recording: true, days: 90 });
  });
});
