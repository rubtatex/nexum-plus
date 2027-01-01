import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import type { Permission } from '../src/access/permissions.ts';
import { DASHBOARD_LIMITS } from '../src/api/limits.ts';
import type { Dashboard, DashboardSummary } from '../src/api/types.ts';
import { MIGRATIONS } from '../src/storage/migrations.ts';
import { migrate, openSqliteStorage } from '../src/storage/sqlite.ts';
import { DESCRIPTOR, FakeBox, LEVEL, startWithBoxes, useBoxes } from './fake-integration.ts';
import { browser, connect, onboard, PASSWORD, signInAs, startTestServer, withToken, type Message, type TestServer } from './helpers.ts';

type Client = ReturnType<typeof browser>;

const refused = (status: number, code: string, path?: string) => ({
  status,
  body: { error: { code, ...(path !== undefined && { path }) } },
});

let server: TestServer;
let admin: Client;
let boxes: FakeBox[];
let entry: string;
let adminId: string;

const deviceCard = (device: string, missing: string | null = null) => ({ type: 'device', size: 'normal', device, missing });
const controls = (device: string, capability: string) => ({ type: 'controls', size: 'wide', items: [{ device, capability }] });
const values = (device: string, attribute: string) => ({ type: 'values', size: 'normal', title: 'Values', items: [{ device, attribute }] });

/** Replaces the layout from the present revision. */
const setLayout = async (id: string, sections: object[] | null, send: Client = admin) => {
  const { revision } = (await send('GET', `/dashboards/${id}`)).body;
  return send('PUT', `/dashboards/${id}/layout`, { revision, sections });
};
const read = async (id: string, send: Client = admin) => (await send('GET', `/dashboards/${id}`)).body as Dashboard;
const idsFor = async (send: (method: 'GET', path: string) => Promise<{ body: { id: string }[] }>) =>
  (await send('GET', '/dashboards')).body.map(({ id }) => id);

async function someone(username: string, permissions: Permission[], more: object = {}) {
  const role = (await admin('POST', '/roles', { name: `role of ${username}`, permissions })).body.id as string;
  const { body } = await admin('POST', '/users', { username, role, password: PASSWORD, ...more });
  const { cookie } = await browser(server)('POST', '/auth/login', { username, password: PASSWORD });
  return { id: body.id as string, role, cookie: cookie!, send: browser(server, cookie) };
}

beforeEach(async () => {
  boxes = [new FakeBox({ key: 'a', name: 'a' }), new FakeBox({ key: 'b', name: 'b' })];
  const started = await startWithBoxes(boxes);
  server = started.server;
  admin = started.send;
  entry = started.entry.id;
  adminId = started.userId;
});

describe('the first dashboard', () => {
  it('shows every device by itself until someone composes it, and again when asked to', async () => {
    expect((await admin('GET', '/dashboards')).body).toEqual([
      { id: 'home', name: null, icon: null, roles: null, automatic: true, revision: expect.any(String) },
    ]);
    const automatic = await read('home');
    expect(automatic).toMatchObject({ automatic: true, sections: [{ cards: [deviceCard('a'), deviceCard('b')] }] });

    const composed = await setLayout('home', [{ title: 'Mine', cards: [{ ...deviceCard('b'), size: 'wide' }] }]);
    expect(composed).toMatchObject({ status: 200, body: { automatic: false } });
    expect(composed.body.revision).not.toBe(automatic.revision);
    expect(await read('home')).toEqual(composed.body);
    expect(composed.body.sections).toEqual([{ title: 'Mine', cards: [{ ...deviceCard('b'), size: 'wide' }] }]);

    // Back to what it was, to the revision.
    expect((await setLayout('home', null)).body).toEqual(automatic);
  });

  it('follows the devices while it is automatic, and not once it is composed', async () => {
    const both = await read('home');
    await admin('PATCH', '/integrations/fake', { enabled: false });
    expect(await read('home')).toMatchObject({ automatic: true, sections: [{ cards: [] }] });
    // Composing from what was on screen before would lose what came or went since.
    const late = { revision: both.revision, sections: both.sections };
    expect(await admin('PUT', '/dashboards/home/layout', late)).toMatchObject(refused(409, 'layout_changed'));
    await admin('PATCH', '/integrations/fake', { enabled: true });
    expect(await read('home')).toEqual(both);

    // Sent back as it was given.
    expect(await admin('PUT', '/dashboards/home/layout', late)).toMatchObject({ status: 200, body: { automatic: false } });
    useBoxes(...boxes, new FakeBox({ key: 'c', name: 'c' }));
    await admin('POST', `/entries/${entry}/reload`);
    expect((await admin('GET', '/devices')).body).toHaveLength(3);
    expect((await read('home')).sections[0]!.cards).toHaveLength(2);
    expect((await setLayout('home', null)).body.sections[0].cards).toHaveLength(3);
  });

  it('shows more devices than a composed section may hold', async () => {
    useBoxes(...Array.from({ length: 201 }, (_, index) => new FakeBox({ key: `k${index}`, name: `k${index}` })));
    await admin('POST', `/entries/${entry}/reload`);
    // With the two from before, which are not forgotten.
    expect((await read('home')).sections[0]!.cards).toHaveLength(203);
  });

  it('is there in a database made before dashboards, as is every account', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'nexum-test-'));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    const path = join(folder, 'nexum.db');
    const db = new DatabaseSync(path);
    migrate(db, MIGRATIONS.filter(({ version }) => version <= 6));
    db.exec(`
      INSERT INTO users (id, username, display_name, role_id, password_hash, created_at) VALUES ('u', 'sam', 'Sam', 'viewer', '', 1);
      INSERT INTO enabled_integrations VALUES ('fake');
      INSERT INTO entries (id, integration_id, title, data, discovered, created_at) VALUES ('e', 'fake', 'E', '{}', '[]', 1);
      INSERT INTO device_ids VALUES ('old', 'fake', 'one');
      INSERT INTO devices VALUES ('old', 'e', 'fake', 'one', 'Old', '${JSON.stringify(DESCRIPTOR)}', 1);
    `);
    db.close();

    const storage = openSqliteStorage(path);
    const old = await startTestServer({ storage, integrationsPath: join(import.meta.dirname, 'integrations') });
    const { secret } = old.accounts.openSession(old.accounts.getUser('u'));
    const sam = browser(old, `nexum_session=${secret}`);
    expect(await read('home', sam)).toMatchObject({ automatic: true, sections: [{ cards: [deviceCard('old')] }] });
    expect((await sam('GET', '/auth/opening-dashboard')).body).toEqual({ chosen: null, opens: 'home' });
    expect((await sam('GET', '/devices/old')).body.cards).toEqual([]);
    await old.app.close();
    storage.close();
  });
});

describe('dashboards', () => {
  it('are created empty or as a copy, renamed, put in order and deleted, except the last', async () => {
    const created = await admin('POST', '/dashboards', { name: ' Salon d’été ', icon: 'couch' });
    expect(created).toMatchObject({
      status: 201,
      body: { id: 'salon_d_ete', name: 'Salon d’été', icon: 'couch', roles: null, automatic: false, sections: [] },
    });
    await setLayout('salon_d_ete', [{ cards: [deviceCard('a')] }]);
    await admin('PATCH', '/dashboards/salon_d_ete', { roles: ['viewer'] });
    const copy = await admin('POST', '/dashboards', { name: 'Salon d’été', copyOf: 'salon_d_ete' });
    expect(copy.body).toMatchObject({ id: 'salon_d_ete_2', icon: 'couch', roles: ['viewer'], sections: [{ cards: [deviceCard('a')] }] });
    const other = { name: '居間', copyOf: 'home', icon: null, roles: [] };
    expect((await admin('POST', '/dashboards', other)).body).toMatchObject({ id: 'dashboard', icon: null, roles: [], automatic: true });

    const before = await read('salon_d_ete');
    const renamed = await admin('PATCH', '/dashboards/salon_d_ete', { name: 'Bedroom', icon: null });
    expect(renamed.body).toEqual({ ...before, name: 'Bedroom', icon: null });

    const order = ['dashboard', 'salon_d_ete', 'home', 'salon_d_ete_2'];
    expect(((await admin('PUT', '/dashboards/order', { order })).body as DashboardSummary[]).map(({ id }) => id)).toEqual(order);
    expect(await idsFor(admin)).toEqual(order);
    for (const wrong of [order.slice(1), [...order.slice(1), 'nope']]) {
      expect(await admin('PUT', '/dashboards/order', { order: wrong })).toMatchObject(refused(409, 'dashboards_changed'));
    }

    for (const id of order.slice(1)) expect((await admin('DELETE', `/dashboards/${id}`)).status).toBe(204);
    expect(await admin('DELETE', '/dashboards/dashboard')).toMatchObject(refused(409, 'last_dashboard'));
    expect(await idsFor(admin)).toEqual(['dashboard']);
  });

  it('that do not exist are refused, and so are unknown roles', async () => {
    for (const [method, path, body] of [
      ['GET', '/dashboards/nope'],
      ['PATCH', '/dashboards/nope', { name: 'x' }],
      ['PUT', '/dashboards/nope/layout', { revision: '', sections: null }],
      ['DELETE', '/dashboards/nope'],
      ['PUT', '/auth/opening-dashboard', { dashboard: 'nope' }],
    ] as const) {
      expect(await admin(method, path, body), `${method} ${path}`).toMatchObject(refused(404, 'unknown_dashboard'));
    }
    expect(await admin('POST', '/dashboards', { name: 'x', copyOf: 'nope' })).toMatchObject(refused(400, 'unknown_dashboard', '/copyOf'));
    expect(await admin('PATCH', '/dashboards/home', { roles: ['viewer', 'nope'] })).toMatchObject(refused(400, 'unknown_role', '/roles/1'));
  });

  it('are kept across restarts', async () => {
    await setLayout('home', [{ cards: [controls('a', 'level'), values('b', 'battery')] }]);
    const before = await read('home');
    const again = await startTestServer({ storage: server.storage, integrationsPath: join(import.meta.dirname, 'integrations') });
    const { secret } = again.accounts.openSession(again.accounts.getUser(adminId));
    expect(await read('home', browser(again, `nexum_session=${secret}`))).toEqual(before);
  });
});

describe('who sees and changes dashboards', () => {
  beforeEach(async () => {
    await admin('POST', '/dashboards', { name: 'Guests', roles: ['viewer'] });
    await admin('POST', '/dashboards', { name: 'Hidden', roles: [] });
  });

  it('depends on the role, except for whoever may edit them', async () => {
    const viewer = browser(server, (await signInAs(server, 'viewer')).cookie);
    const controller = browser(server, (await signInAs(server, 'controller')).cookie);
    const guest = await someone('guest', ['devices.view']);
    expect(await idsFor(admin)).toEqual(['home', 'guests', 'hidden']);
    expect(await idsFor(controller)).toEqual(['home', 'guests', 'hidden']);
    expect(await idsFor(viewer)).toEqual(['home', 'guests']);
    expect(await idsFor(guest.send)).toEqual(['home']);
    expect(await guest.send('GET', '/dashboards/guests')).toMatchObject(refused(404, 'unknown_dashboard'));

    // Someone may be left with none.
    await admin('PATCH', '/dashboards/home', { roles: ['viewer'] });
    expect(await idsFor(guest.send)).toEqual([]);
    expect((await guest.send('GET', '/auth/opening-dashboard')).body).toEqual({ chosen: null, opens: null });
    const blind = await someone('blind', ['system.view']);
    for (const path of ['/dashboards', '/dashboards/home', '/auth/opening-dashboard']) {
      expect(await blind.send('GET', path), path).toMatchObject(refused(403, 'forbidden'));
    }
  });

  const writes = [
    ['POST', '/dashboards', { name: 'x' }],
    ['PATCH', '/dashboards/home', { name: 'x' }],
    ['PUT', '/dashboards/home/layout', { revision: '', sections: null }],
    ['PUT', '/dashboards/order', { order: [] }],
    ['DELETE', '/dashboards/home'],
  ] as const;

  it('is not for a viewer to change, nor for who may not see devices', async () => {
    const viewer = browser(server, (await signInAs(server, 'viewer')).cookie);
    const blind = await someone('blind', ['dashboards.edit']);
    for (const [method, path, body] of writes) {
      expect(await viewer(method, path, body), path).toMatchObject(refused(403, 'forbidden'));
      expect(await blind.send(method, path, body), path).toMatchObject(refused(403, 'forbidden'));
    }
    expect(await viewer('GET', '/dashboard-roles')).toMatchObject(refused(403, 'forbidden'));
    const controller = browser(server, (await signInAs(server, 'controller')).cookie);
    expect((await controller('GET', '/dashboard-roles')).body).toContainEqual({ id: 'viewer', name: 'Viewer' });
    expect((await setLayout('home', [], controller)).status).toBe(200);
  });

  it('is narrower for a token that may not edit, which still sees what its owner sees', async () => {
    const make = async (...permissions: Permission[]) =>
      withToken(server, (await admin('POST', '/auth/tokens', { kind: 'api', name: 'x', permissions })).body.token);
    const reader = await make('devices.view');
    expect(await idsFor(reader)).toEqual(['home', 'guests', 'hidden']);
    for (const [method, path, body] of writes) {
      expect(await reader(method, path, body), path).toMatchObject(refused(403, 'forbidden'));
    }
    const editor = await make('devices.view', 'dashboards.edit');
    expect((await editor('PATCH', '/dashboards/home', { name: 'By token' })).status).toBe(200);
    expect(await editor('PUT', '/auth/opening-dashboard', { dashboard: 'home' })).toMatchObject(refused(403, 'token_not_allowed'));
    expect(await (await make('system.view'))('GET', '/dashboards')).toMatchObject(refused(403, 'forbidden'));
  });

  it('is the same for an account restricted to some devices', async () => {
    const guest = await someone('guest', ['devices.view'], { restrictions: { devices: ['a'], maxSensitivity: 'none' } });
    expect((await read('home', guest.send)).sections[0]!.cards).toEqual([deviceCard('a'), deviceCard('b')]);
  });

  it('forgets a role that is deleted, without ever meaning "everyone"', async () => {
    const { body: role } = await admin('POST', '/roles', { name: 'Short', permissions: ['devices.view'] });
    await admin('PATCH', '/dashboards/guests', { roles: [role.id, 'viewer'] });
    await admin('PATCH', '/dashboards/hidden', { roles: [role.id] });
    await admin('DELETE', `/roles/${role.id}`);
    expect(((await admin('GET', '/dashboards')).body as DashboardSummary[]).map(({ roles }) => roles)).toEqual([null, ['viewer'], []]);
  });
});

describe('the dashboard an account opens on', () => {
  it('is its own choice, which waits while it cannot be seen and is forgotten once deleted', async () => {
    await admin('POST', '/dashboards', { name: 'Guests', roles: ['viewer'] });
    await admin('POST', '/dashboards', { name: 'Hidden', roles: [] });
    const viewer = browser(server, (await signInAs(server, 'viewer')).cookie);
    const opening = async (send = viewer) => (await send('GET', '/auth/opening-dashboard')).body as object;
    expect(await opening()).toEqual({ chosen: null, opens: 'home' });
    expect((await viewer('PUT', '/auth/opening-dashboard', { dashboard: 'guests' })).body).toEqual({ chosen: 'guests', opens: 'guests' });
    expect(await opening(admin)).toEqual({ chosen: null, opens: 'home' });
    expect(await viewer('PUT', '/auth/opening-dashboard', { dashboard: 'hidden' })).toMatchObject(refused(404, 'unknown_dashboard'));

    await admin('PATCH', '/dashboards/guests', { roles: ['controller'] });
    expect(await opening()).toEqual({ chosen: 'guests', opens: 'home' });
    await admin('PATCH', '/dashboards/guests', { roles: null });
    expect(await opening()).toEqual({ chosen: 'guests', opens: 'guests' });
    await admin('DELETE', '/dashboards/guests');
    expect(await opening()).toEqual({ chosen: null, opens: 'home' });

    await viewer('PUT', '/auth/opening-dashboard', { dashboard: 'home' });
    expect((await viewer('PUT', '/auth/opening-dashboard', { dashboard: null })).body).toEqual({ chosen: null, opens: 'home' });
  });
});

describe('a layout', () => {
  it('is only replaced from its present revision', async () => {
    const { revision } = await read('home');
    const first = await admin('PUT', '/dashboards/home/layout', { revision, sections: [{ cards: [deviceCard('a')] }] });
    const second = { revision, sections: [{ cards: [deviceCard('b')] }] };
    expect(await admin('PUT', '/dashboards/home/layout', second)).toMatchObject(refused(409, 'layout_changed'));
    // A new name is no reason to refuse it.
    await admin('PATCH', '/dashboards/home', { name: 'Mine' });
    const third = await admin('PUT', '/dashboards/home/layout', { ...second, revision: first.body.revision });
    expect(third).toMatchObject({ status: 200, body: { name: 'Mine', sections: [{ cards: [deviceCard('b')] }] } });
  });

  it('only names what exists, and the refusal tells the place', async () => {
    const at = '/sections/1/cards/1';
    for (const [card, code, path] of [
      [deviceCard('nope'), 'unknown_device', at],
      [controls('nope', 'level'), 'unknown_device', `${at}/items/0`],
      [controls('a', 'battery'), 'unknown_capability', `${at}/items/0`],
      [{ ...controls('a', 'level'), items: [controls('b', 'light').items[0], { device: 'b', capability: 'x' }] }, 'unknown_capability', `${at}/items/1`],
      [values('a', 'level'), 'unknown_attribute', `${at}/items/0`],
      [{ type: 'integration', size: 'normal', device: 'a', card: 'nope' }, 'unknown_card', at],
    ] as const) {
      const response = await setLayout('home', [{ cards: [] }, { cards: [deviceCard('a'), card] }]);
      expect(response, JSON.stringify(card)).toMatchObject(refused(400, code, path));
    }
    expect((await read('home')).automatic).toBe(true);
  });

  it('has a strict shape and limits', async () => {
    const { revision } = await read('home');
    const many = (count: number, value: object) => Array.from({ length: count }, () => value);
    const item = { device: 'a', capability: 'level' };
    for (const sections of [
      [{ cards: [{ ...deviceCard('a'), size: 'huge' }] }],
      [{ cards: [{ type: 'device', device: 'a' }] }],
      [{ cards: [{ ...deviceCard('a'), script: 'x' }] }],
      [{ cards: [{ type: 'button', size: 'normal', device: 'a' }] }],
      [{ cards: [{ ...controls('a', 'level'), items: [] }] }],
      [{ cards: [{ ...controls('a', 'level'), items: [item, item] }] }],
      [{ cards: [{ ...controls('a', 'level'), items: Array.from({ length: 65 }, (_, index) => ({ device: 'a', capability: `c${index}` })) }] }],
      [{ cards: [], title: 'x'.repeat(65) }],
      [{ cards: [], title: ' ' }],
      [{ cards: many(201, deviceCard('a')) }],
      many(51, { cards: [] }),
    ]) {
      const response = await admin('PUT', '/dashboards/home/layout', { revision, sections });
      expect(response, JSON.stringify(sections).slice(0, 80)).toMatchObject(refused(400, 'invalid_request'));
    }
    expect(await setLayout('home', many(3, { cards: many(170, deviceCard('a')) }))).toMatchObject(refused(400, 'too_many_cards'));
    for (const body of [{ name: ' ' }, { name: 'x'.repeat(65) }, { icon: '<b>' }, { roles: ['viewer', 'viewer'] }, {}, { sections: [] }]) {
      expect(await admin('PATCH', '/dashboards/home', body), JSON.stringify(body)).toMatchObject(refused(400, 'invalid_request'));
    }

    for (let count = 1; count < DASHBOARD_LIMITS.dashboards; count += 1) {
      expect((await admin('POST', '/dashboards', { name: 'More' })).status).toBe(201);
    }
    expect(await admin('POST', '/dashboards', { name: 'More' })).toMatchObject(refused(409, 'too_many_dashboards'));
  });

  it('may show automations, and says when one is gone', async () => {
    const card = { type: 'automation', size: 'wide', automation: 'evening' };
    expect(await setLayout('home', [{ cards: [card] }])).toMatchObject(refused(400, 'unknown_automation', '/sections/0/cards/0'));
    await admin('POST', '/automations', { name: 'Evening', text: 'actions: [{ wait: 1s }]' });
    expect(await setLayout('home', [{ cards: [card] }])).toMatchObject({ status: 200, body: { sections: [{ cards: [{ ...card, missing: null }] }] } });
    const before = await read('home');
    await admin('DELETE', '/automations/evening');
    const after = await read('home');
    expect(after.sections[0]!.cards).toEqual([{ ...card, missing: 'automation' }]);
    expect(after.revision).not.toBe(before.revision);
    // It may stay, as it was sent.
    expect((await setLayout('home', after.sections)).status).toBe(200);
    expect(await setLayout('home', [{ cards: [{ ...card, device: 'a' }] }])).toMatchObject(refused(400, 'invalid_request'));
  });

  it('survives what it names, says what is missing, and works again when it returns', async () => {
    const sections = [{ cards: [deviceCard('a'), controls('a', 'level'), values('a', 'battery'), deviceCard('b')] }];
    await setLayout('home', sections);
    const before = await read('home');
    const missing = async () => {
      const { cards } = (await read('home')).sections[0]!;
      return cards.map((card) => ('items' in card ? card.items[0]!.missing : card.missing));
    };
    expect(await missing()).toEqual([null, null, null, null]);

    // The capability and the attribute go, then come back.
    const [a] = boxes;
    a!.handle.describe({ ...a!.descriptor, attributes: [], capabilities: [{ ...LEVEL, key: 'other' }] });
    expect(await missing()).toEqual([null, 'capability', 'attribute', null]);
    // The rest can be rearranged around them, as they were given or without what the server says of them.
    const gone = await read('home');
    expect(gone.revision).not.toBe(before.revision);
    const moved = [{ cards: [controls('a', 'level')] }, { cards: gone.sections[0]!.cards.slice(2) }];
    expect(await setLayout('home', moved)).toMatchObject({ status: 200, body: { sections: [{ cards: [{ items: [{ missing: 'capability' }] }] }, {}] } });
    // But nothing that is gone can be added.
    expect(await setLayout('home', [{ cards: [controls('a', 'light')] }])).toMatchObject(refused(400, 'unknown_capability'));
    expect((await setLayout('home', sections)).status).toBe(200);
    a!.handle.describe(a!.descriptor);
    expect(await read('home')).toEqual(before);

    await admin('PATCH', '/integrations/fake', { enabled: false });
    expect(await missing()).toEqual(['integration', 'integration', 'integration', 'integration']);
    expect((await setLayout('home', sections)).status).toBe(200);
    // Removed while it was hidden.
    await admin('DELETE', `/entries/${entry}`);
    expect(await missing()).toEqual(['device', 'device', 'device', 'device']);
    const copy = await admin('POST', '/dashboards', { name: 'Copy', copyOf: 'home' });
    expect(copy.body.sections).toEqual((await read('home')).sections);
    expect((await setLayout('copy', [{ cards: [deviceCard('b')] }])).status).toBe(200);
    expect(await setLayout('copy', [{ cards: [deviceCard('a')] }])).toMatchObject(refused(400, 'unknown_device'));

    await admin('PATCH', '/integrations/fake', { enabled: true });
    await admin('POST', '/flows', { integration: 'fake' });
    expect(await read('home')).toEqual(before);
  });
});

describe('the live topic of dashboards', () => {
  async function follow(cookie: string) {
    const client = await connect(server, { cookie });
    client.send({ id: 1, type: 'subscribe', topic: 'dashboards' });
    await client.next();
    const snapshot = await client.next();
    /** The next message about dashboards. */
    const next = async (): Promise<Message> => {
      let message = await client.next();
      while (message.type !== 'closed' && message.topic !== 'dashboards') message = await client.next();
      return message;
    };
    return { client, snapshot, next };
  }
  const patch = (changes: object, removed: string[] = []) => ({ type: 'patch', topic: 'dashboards', changes, removed });
  const keysOf = (id: string) => ['name', 'icon', 'order', 'roles', 'automatic', 'revision'].map((key) => `${id}.${key}`);

  beforeEach(async () => {
    await server.app.listen({ host: '127.0.0.1', port: 0 });
  });

  it('tells each caller what they see of what changes, and nothing else', async () => {
    const { cookie, id } = await signInAs(server, 'viewer');
    const viewer = await follow(cookie);
    const { revision } = await read('home');
    expect(viewer.snapshot).toEqual({
      type: 'snapshot',
      topic: 'dashboards',
      state: { opens: 'home', 'home.name': null, 'home.icon': null, 'home.order': 0, 'home.roles': null, 'home.automatic': true, 'home.revision': revision },
    });

    await admin('POST', '/dashboards', { name: 'Hidden', roles: ['admin'] });
    await admin('PATCH', '/dashboards/home', { name: 'Mine' });
    expect(await viewer.next()).toEqual(patch({ 'home.name': 'Mine' }));
    await admin('PATCH', '/dashboards/hidden', { roles: ['admin', 'viewer'] });
    expect(await viewer.next()).toMatchObject(patch({ 'hidden.name': 'Hidden', 'hidden.order': 1, 'hidden.roles': 'admin viewer' }));
    await browser(server, cookie)('PUT', '/auth/opening-dashboard', { dashboard: 'hidden' });
    expect(await viewer.next()).toEqual(patch({ opens: 'hidden' }));
    const changed = await setLayout('home', []);
    expect(await viewer.next()).toEqual(patch({ 'home.automatic': false, 'home.revision': changed.body.revision }));
    await admin('PATCH', '/dashboards/hidden', { roles: [] });
    expect(await viewer.next()).toEqual({ ...patch({ opens: 'home' }), removed: expect.arrayContaining(keysOf('hidden')) });

    // Another role, other dashboards, at once.
    await admin('PATCH', `/users/${id}`, { role: 'controller' });
    expect(await viewer.next()).toMatchObject(patch({ 'hidden.name': 'Hidden' }));
    const { body: role } = await admin('POST', '/roles', { name: 'Blind', permissions: ['system.view'] });
    await admin('PATCH', `/users/${id}`, { role: role.id });
    expect(await viewer.next()).toEqual({ type: 'closed', topic: 'dashboards' });
  });

  it('gives an automatic dashboard another revision when a device comes or goes', async () => {
    const { next } = await follow((await signInAs(server, 'viewer')).cookie);
    const { revision } = await read('home');
    // Its state is no matter for a layout.
    boxes[0]!.handle.setAvailable();
    await admin('PATCH', '/devices/a', { name: 'Renamed' });
    await admin('PUT', '/devices/a/limits/level', { max: 10 });
    await admin('DELETE', `/entries/${entry}`);
    const message = await next();
    expect(message).toEqual(patch({ 'home.revision': expect.any(String) }));
    expect((message.changes as Record<string, unknown>)['home.revision']).not.toBe(revision);
  });

  it('tells editors that a role is gone', async () => {
    const { cookie } = await signInAs(server, 'admin');
    const { body: role } = await admin('POST', '/roles', { name: 'Short', permissions: [] });
    await admin('PATCH', '/dashboards/home', { roles: [role.id] });
    const { next } = await follow(cookie);
    await admin('DELETE', `/roles/${role.id}`);
    expect(await next()).toEqual(patch({ 'home.roles': '' }));
  });
});

it('a fresh server has one dashboard before anybody comes', async () => {
  const fresh = await startTestServer({ integrationsPath: 'does-not-exist' });
  const { cookie } = await onboard(fresh);
  expect(await read('home', browser(fresh, cookie))).toMatchObject({ automatic: true, sections: [{ cards: [] }] });
});
