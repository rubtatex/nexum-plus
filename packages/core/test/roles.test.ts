import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { Accounts } from '../src/access/accounts.ts';
import { PERMISSIONS, type Permission } from '../src/access/permissions.ts';
import { hashSecret } from '../src/access/secrets.ts';
import { MIGRATIONS } from '../src/storage/migrations.ts';
import { migrate, openSqliteStorage } from '../src/storage/sqlite.ts';
import { FakeBox, LEVEL, startWithBoxes } from './fake-integration.ts';
import { API_PERMISSIONS, browser, onboard, PASSWORD, signInAs, startTestServer, withToken, type TestServer } from './helpers.ts';

const TOMORROW = () => new Date(Date.now() + 86_400_000).toISOString();
const NEXT_WEEK = () => new Date(Date.now() + 7 * 86_400_000).toISOString();
const refused = (status: number, code: string) => ({ status, body: { error: { code } } });

let server: TestServer;
let admin: ReturnType<typeof browser>;
let adminId: string;

/** Someone with a role made of these permissions, and what else the account carries. */
async function someone(username: string, permissions: Permission[], more: object = {}) {
  const role = (await admin('POST', '/roles', { name: `role of ${username}`, permissions })).body;
  const created = await admin('POST', '/users', { username, role: role.id, password: PASSWORD, ...more });
  expect(created.status).toBe(201);
  const { cookie } = await browser(server)('POST', '/auth/login', { username, password: PASSWORD });
  return { id: created.body.id as string, role: role.id as string, cookie: cookie!, send: browser(server, cookie) };
}

describe('roles', () => {
  beforeEach(async () => {
    server = await startTestServer();
    const { cookie, id } = await onboard(server);
    admin = browser(server, cookie);
    adminId = id;
  });

  it('are created, changed at once for whoever has them, and deleted once unused', async () => {
    const created = await admin('POST', '/roles', { name: ' Guest ', permissions: ['devices.view'] });
    expect(created).toMatchObject({
      status: 201,
      body: { name: 'Guest', permissions: ['devices.view'], provided: false, users: 0, grantable: true },
    });
    const path = `/roles/${created.body.id}`;
    const user = await admin('POST', '/users', { username: 'guest', role: created.body.id, password: PASSWORD });
    const guest = browser(server, `nexum_session=${server.accounts.openSession(server.accounts.getUser(user.body.id)).secret}`);
    expect((await guest('GET', '/system/info')).status).toBe(403);
    expect(await admin('PATCH', path, { permissions: ['devices.view', 'system.view'], name: 'Visitor' })).toMatchObject({
      status: 200,
      body: { name: 'Visitor', users: 1 },
    });
    expect((await guest('GET', '/system/info')).status).toBe(200);
    expect((await guest('GET', '/auth/me')).body).toMatchObject({
      role: { id: created.body.id, name: 'Visitor' },
      permissions: ['devices.view', 'system.view'],
    });

    expect(await admin('DELETE', path)).toMatchObject(refused(409, 'role_in_use'));
    expect((await guest('GET', '/auth/me')).status).toBe(200);
    await admin('PATCH', `/users/${user.body.id}`, { role: 'viewer' });
    expect((await admin('DELETE', path)).status).toBe(204);
    expect(await admin('PATCH', path, { name: 'x' })).toMatchObject(refused(404, 'role_not_found'));
    expect((await admin('GET', '/roles')).body).toHaveLength(3);
  });

  it('that are provided cannot be changed', async () => {
    for (const id of ['admin', 'controller', 'viewer']) {
      expect(await admin('PATCH', `/roles/${id}`, { name: 'Mine' })).toMatchObject(refused(409, 'provided_role'));
      expect(await admin('PATCH', `/roles/${id}`, { permissions: [] })).toMatchObject(refused(409, 'provided_role'));
      expect(await admin('DELETE', `/roles/${id}`)).toMatchObject(refused(409, 'provided_role'));
    }
    const roles = (await admin('GET', '/roles')).body as { provided: boolean }[];
    expect(roles.every(({ provided }) => provided)).toBe(true);
  });

  it('have distinct names and known permissions', async () => {
    expect(await admin('POST', '/roles', { name: 'VIEWER', permissions: [] })).toMatchObject(refused(409, 'role_name_taken'));
    const { body } = await admin('POST', '/roles', { name: 'Guest', permissions: [] });
    await admin('POST', '/roles', { name: 'Other', permissions: [] });
    expect(await admin('PATCH', `/roles/${body.id}`, { name: 'other' })).toMatchObject(refused(409, 'role_name_taken'));
    expect((await admin('PATCH', `/roles/${body.id}`, { name: 'GUEST' })).status).toBe(200);
    for (const permissions of [['safety.stop', 'safety.stop'], ['everything'], 'users.manage']) {
      expect(await admin('POST', '/roles', { name: 'x', permissions })).toMatchObject(refused(400, 'invalid_request'));
    }
    // A failed change leaves nothing behind.
    expect((await admin('GET', '/roles')).body).toHaveLength(5);
  });

  it('cannot give what whoever edits them does not hold', async () => {
    const manager = await someone('manager', ['users.manage', 'devices.view']);
    const { send } = manager;
    const strong = (await admin('POST', '/roles', { name: 'Strong', permissions: ['devices.control'] })).body.id;
    const exceeds = refused(403, 'exceeds_own_rights');
    // Creating, extending one's own role, extending another, and taking from those who hold more.
    expect(await send('POST', '/roles', { name: 'x', permissions: ['devices.view', 'devices.control'] })).toMatchObject(exceeds);
    expect(await send('PATCH', `/roles/${manager.role}`, { permissions: [...PERMISSIONS] })).toMatchObject(exceeds);
    const weak = (await send('POST', '/roles', { name: 'Weak', permissions: ['devices.view'] })).body.id;
    expect(await send('PATCH', `/roles/${weak}`, { permissions: ['system.manage'] })).toMatchObject(exceeds);
    for (const change of [{ permissions: [] }, { name: 'Renamed' }]) {
      expect(await send('PATCH', `/roles/${strong}`, change)).toMatchObject(exceeds);
    }
    expect(await send('DELETE', `/roles/${strong}`)).toMatchObject(exceeds);
    const roles = (await send('GET', '/roles')).body as { id: string; grantable: boolean }[];
    expect(roles.filter(({ grantable }) => grantable).map(({ id }) => id)).toEqual([manager.role, weak]);
  });
});

describe('managing accounts', () => {
  beforeEach(async () => {
    server = await startTestServer();
    const { cookie, id } = await onboard(server);
    admin = browser(server, cookie);
    adminId = id;
  });

  it('never gives a role that goes further than one’s own, to oneself included', async () => {
    const manager = await someone('manager', ['users.manage', 'devices.view']);
    const exceeds = refused(403, 'exceeds_own_rights');
    const { send } = manager;
    for (const role of ['admin', 'controller', 'viewer']) {
      expect(await send('POST', '/users', { username: `x-${role}`, role, password: PASSWORD })).toMatchObject(exceeds);
      expect(await send('PATCH', `/users/${manager.id}`, { role })).toMatchObject(exceeds);
    }
    const weak = (await send('POST', '/roles', { name: 'Weak', permissions: ['devices.view'] })).body.id;
    const guest = await send('POST', '/users', { username: 'guest', role: weak, password: PASSWORD });
    expect(guest).toMatchObject({ status: 201, body: { manageable: true } });
    expect(await send('PATCH', `/users/${guest.body.id}`, { role: 'admin' })).toMatchObject(exceeds);
    expect((await send('PATCH', `/users/${guest.body.id}`, { displayName: 'Guest' })).status).toBe(200);
  });

  it('never touches an account that holds more, whose password would be a way in', async () => {
    const { send } = await someone('manager', ['users.manage', 'devices.view']);
    await admin('POST', '/auth/tokens', { kind: 'api', name: 'Mine', permissions: ['devices.view'] });
    const [token] = (await send('GET', `/users/${adminId}/tokens`)).body;
    for (const response of [
      await send('PATCH', `/users/${adminId}`, { password: 'now it is mine' }),
      await send('PATCH', `/users/${adminId}`, { disabled: true }),
      await send('PATCH', `/users/${adminId}`, { displayName: 'Fool' }),
      await send('DELETE', `/users/${adminId}`),
      await send('DELETE', `/users/${adminId}/tokens/${token.id}`),
    ]) {
      expect(response).toMatchObject(refused(403, 'exceeds_own_rights'));
    }
    const users = (await send('GET', '/users')).body as { id: string; manageable: boolean }[];
    expect(users.map(({ manageable }) => manageable)).toEqual([false, true]);
  });

  it('never gives an expiry later than one’s own, nor widens restrictions', async () => {
    const own = { restrictions: { maxSensitivity: 'low' }, expiresAt: TOMORROW() };
    const { send, id, role } = await someone('manager', ['users.manage'], own);
    const exceeds = refused(403, 'exceeds_own_rights');
    const create = (username: string, more: object) => send('POST', '/users', { username, role, password: PASSWORD, ...more });
    for (const more of [
      { expiresAt: null },
      { expiresAt: NEXT_WEEK() },
      { restrictions: { maxSensitivity: null } },
      { restrictions: { maxSensitivity: 'high' } },
    ]) {
      expect(await create('x1', more), JSON.stringify(more)).toMatchObject(exceeds);
      expect(await send('PATCH', `/users/${id}`, more), JSON.stringify(more)).toMatchObject(exceeds);
    }
    // What is not said is what the creator has.
    expect(await create('x2', {})).toMatchObject({ status: 201, body: { ...own, restrictions: { devices: null, maxSensitivity: 'low', ceilings: [] } } });
    expect((await create('x3', { restrictions: { maxSensitivity: 'none' } })).status).toBe(201);
    expect((await send('PATCH', `/users/${id}`, { restrictions: { maxSensitivity: 'none' } })).status).toBe(200);
    // Narrowing oneself is for good.
    expect(await send('PATCH', `/users/${id}`, { restrictions: { maxSensitivity: 'low' } })).toMatchObject(exceeds);
  });

  it('is checked again after the time a password takes', async () => {
    const manager = await someone('manager', [...PERMISSIONS]);
    const pending = manager.send('POST', '/users', { username: 'late', role: 'admin', password: PASSWORD });
    await admin('PATCH', `/users/${manager.id}`, { role: 'viewer' });
    expect((await pending).status).toBe(403);
    expect(server.accounts.listUsers().map(({ username }) => username)).not.toContain('late');
  });

  it('refuses what makes no sense', async () => {
    const user = (more: object) => admin('POST', '/users', { username: 'sam', role: 'viewer', password: PASSWORD, ...more });
    expect(await user({ expiresAt: '2020-01-01T00:00:00Z' })).toMatchObject(refused(400, 'expiry_in_past'));
    expect(await user({ expiresAt: 'tomorrow' })).toMatchObject(refused(400, 'invalid_request'));
    expect(await user({ restrictions: { devices: ['nope'] } })).toMatchObject(refused(400, 'unknown_device'));
    const ceiling = { device: 'nope', capability: 'level', max: 1 };
    expect(await user({ restrictions: { ceilings: [ceiling] } })).toMatchObject(refused(400, 'unknown_device'));
    expect(await user({ restrictions: { hidden: true } })).toMatchObject(refused(400, 'invalid_request'));
    expect(server.accounts.listUsers()).toHaveLength(1);
  });

  it('always leaves someone who holds everything, for good', async () => {
    const everything = (await admin('POST', '/roles', { name: 'Everything', permissions: [...PERMISSIONS] })).body.id;
    const users = (await admin('POST', '/roles', { name: 'Users only', permissions: ['users.manage'] })).body.id;
    const last = refused(409, 'last_administrator');
    const self = `/users/${adminId}`;
    const attempts = async () => [
      await admin('PATCH', self, { expiresAt: TOMORROW() }),
      await admin('PATCH', self, { role: 'viewer' }),
      await admin('PATCH', self, { role: users }),
      await admin('PATCH', self, { disabled: true }),
      await admin('PATCH', self, { restrictions: { maxSensitivity: 'low' } }),
      await admin('PATCH', self, { restrictions: { devices: [] } }),
      await admin('DELETE', self),
    ];
    for (const response of await attempts()) expect(response).toMatchObject(last);
    // Someone who will expire does not count, nor does someone disabled.
    const second = (await admin('POST', '/users', { username: 'second', role: 'admin', password: PASSWORD, expiresAt: TOMORROW() })).body;
    const third = (await admin('POST', '/users', { username: 'third', role: 'admin', password: PASSWORD })).body;
    await admin('PATCH', `/users/${third.id}`, { disabled: true });
    for (const response of await attempts()) expect(response).toMatchObject(last);

    // Through the role itself.
    expect((await admin('PATCH', self, { role: everything })).status).toBe(200);
    for (const permissions of [[], ['users.manage']]) {
      expect(await admin('PATCH', `/roles/${everything}`, { permissions })).toMatchObject(last);
    }
    expect((await admin('GET', '/auth/me')).body.permissions).toHaveLength(PERMISSIONS.length);
    expect((await admin('GET', '/auth/me')).body).toMatchObject({ restrictions: { devices: null }, expiresAt: null });
    await admin('PATCH', `/users/${second.id}`, { expiresAt: null });
    expect((await admin('PATCH', self, { expiresAt: TOMORROW() })).status).toBe(200);
  });
});

describe('access tokens', () => {
  beforeEach(async () => {
    server = await startTestServer();
    const { cookie, id } = await onboard(server);
    admin = browser(server, cookie);
    adminId = id;
  });

  it('carry a part of what their owner holds, and never more', async () => {
    const owner = await someone('owner', ['devices.view', 'system.view'], { restrictions: { maxSensitivity: 'low' }, expiresAt: TOMORROW() });
    const exceeds = refused(403, 'exceeds_own_rights');
    for (const more of [
      { permissions: ['devices.control'] },
      { permissions: ['devices.view', 'users.manage'] },
      { restrictions: { maxSensitivity: 'high' } },
      { restrictions: { maxSensitivity: null } },
      { expiresAt: NEXT_WEEK() },
      { expiresAt: null },
    ]) {
      expect(await owner.send('POST', '/auth/tokens', { kind: 'api', name: 'x', permissions: ['system.view'], ...more }), JSON.stringify(more)).toMatchObject(exceeds);
    }
    const { body, status } = await owner.send('POST', '/auth/tokens', { kind: 'api', name: 'Screen', permissions: ['system.view'] });
    expect(status).toBe(201);
    expect(body.accessToken).toMatchObject({
      permissions: ['system.view'],
      restrictions: { devices: null, maxSensitivity: 'low', ceilings: [] },
      effective: { permissions: ['system.view'], restrictions: { maxSensitivity: 'low' } },
      expired: false,
    });
    const token = withToken(server, body.token);
    expect((await token('GET', '/system/info')).status).toBe(200);
    expect(await token('GET', '/devices')).toMatchObject(refused(403, 'forbidden'));
    expect((await token('GET', '/auth/me')).body).toMatchObject({ token: { name: 'Screen' }, permissions: ['system.view'] });

    const path = `/auth/tokens/${body.accessToken.id}`;
    for (const more of [{ permissions: ['devices.control'] }, { restrictions: { maxSensitivity: 'critical' } }, { expiresAt: null }]) {
      expect(await owner.send('PATCH', path, more), JSON.stringify(more)).toMatchObject(exceeds);
    }
    expect((await owner.send('PATCH', path, { permissions: ['devices.view'], name: 'Panel' })).body).toMatchObject({ name: 'Panel' });
    expect((await token('GET', '/system/info')).status).toBe(403);
    expect((await token('GET', '/devices')).status).toBe(200);
  });

  it('follow an owner who holds less, and do not follow one who holds more', async () => {
    const owner = await someone('owner', ['devices.view', 'system.view']);
    const { body } = await owner.send('POST', '/auth/tokens', { kind: 'api', name: 'Phone', permissions: ['devices.view', 'system.view'] });
    const token = withToken(server, body.token);
    const permissions = async () => (await token('GET', '/auth/me')).body.permissions as string[];
    await admin('PATCH', `/roles/${owner.role}`, { permissions: ['devices.view'] });
    expect(await permissions()).toEqual(['devices.view']);
    // Still editable, though it was given more than its owner now holds.
    expect((await owner.send('PATCH', `/auth/tokens/${body.accessToken.id}`, { name: 'Tablet' })).body).toMatchObject({
      name: 'Tablet',
      permissions: ['devices.view', 'system.view'],
      effective: { permissions: ['devices.view'] },
    });
    await admin('PATCH', `/users/${owner.id}`, { role: 'admin' });
    expect(await permissions()).toEqual(['devices.view', 'system.view']);
    await admin('PATCH', `/users/${owner.id}`, { restrictions: { maxSensitivity: 'none' } });
    expect((await token('GET', '/auth/me')).body.restrictions).toMatchObject({ maxSensitivity: 'none' });
    await admin('PATCH', `/users/${owner.id}`, { disabled: true });
    expect((await token('GET', '/auth/me')).status).toBe(401);
  });

  it('cannot manage accounts, roles or tokens, whatever they carry', async () => {
    const { body } = await admin('POST', '/auth/tokens', { kind: 'api', name: 'All', permissions: [...PERMISSIONS] });
    const token = withToken(server, body.token);
    expect((await token('GET', '/auth/me')).body.permissions).not.toContain('users.manage');
    const self = `/auth/tokens/${body.accessToken.id}`;
    for (const response of [
      await token('GET', '/users'),
      await token('POST', '/users', { username: 'x1', role: 'admin', password: PASSWORD }),
      await token('PATCH', `/users/${adminId}`, { password: 'now it is mine' }),
      await token('DELETE', `/users/${adminId}`),
      await token('GET', `/users/${adminId}/tokens`),
      await token('DELETE', `/users/${adminId}/tokens/${body.accessToken.id}`),
      await token('GET', '/roles'),
      await token('POST', '/roles', { name: 'x', permissions: [] }),
      await token('PATCH', '/roles/viewer', { permissions: [...PERMISSIONS] }),
      await token('DELETE', '/roles/viewer'),
      await token('POST', '/auth/tokens', { kind: 'api', name: 'Child', permissions: ['devices.view'] }),
      await token('PATCH', self, { expiresAt: null }),
      await token('DELETE', self),
      await token('PUT', '/auth/password', { currentPassword: PASSWORD, newPassword: 'now it is mine' }),
    ]) {
      expect(response).toMatchObject(refused(403, 'token_not_allowed'));
    }
    // It may still end itself.
    expect((await token('POST', '/auth/logout')).status).toBe(204);
    expect((await token('GET', '/auth/me')).status).toBe(401);
  });

  it('are not made without a kind and at least one permission', async () => {
    for (const kind of ['api', 'mcp'] as const) {
      for (const more of [{}, { permissions: [] }, { permissions: null }]) {
        expect(await admin('POST', '/auth/tokens', { kind, name: 'x', ...more }), JSON.stringify({ kind, more })).toMatchObject(refused(400, 'invalid_request'));
      }
      const { auth } = server.accounts.openSession(server.accounts.getUser(adminId));
      expect(() => server.accounts.createAccessToken(auth, { kind, name: 'x', permissions: [] })).toThrow('at least one permission');
      const { body } = await admin('POST', '/auth/tokens', { kind, name: 'x', permissions: ['devices.view'] });
      expect(body.accessToken).toMatchObject({ kind, permissions: ['devices.view'] });
      const path = `/auth/tokens/${body.accessToken.id}`;
      expect(await admin('PATCH', path, { permissions: [] })).toMatchObject(refused(400, 'invalid_request'));
      expect(await admin('PATCH', path, { kind: kind === 'api' ? 'mcp' : 'api' })).toMatchObject(refused(400, 'invalid_request'));
    }
    for (const kind of [undefined, 'other']) {
      expect(await admin('POST', '/auth/tokens', { kind, name: 'x', permissions: ['devices.view'] })).toMatchObject(refused(400, 'invalid_request'));
    }
    expect(((await admin('GET', '/auth/tokens')).body as { kind: string }[]).map(({ kind }) => kind).sort()).toEqual(['api', 'mcp']);
  });

  it('for the API release the general stop when they may', async () => {
    await admin('POST', '/safety/stop');
    const make = async (permissions: Permission[]) => withToken(server, (await admin('POST', '/auth/tokens', { kind: 'api', name: 'x', permissions })).body.token);
    expect(await (await make(['safety.stop']))('POST', '/safety/release')).toMatchObject(refused(403, 'forbidden'));
    expect(await (await make(['safety.release']))('POST', '/safety/release')).toMatchObject({ status: 200, body: { active: false } });
  });

  it('are listed and revoked by an administrator, without their secret', async () => {
    const { send, id } = await someone('owner', ['devices.view']);
    const { body } = await send('POST', '/auth/tokens', { kind: 'api', name: 'Phone', permissions: ['devices.view'] });
    const listed = await admin('GET', `/users/${id}/tokens`);
    expect(listed.body).toMatchObject([{ name: 'Phone', lastUsedAt: null }]);
    expect(JSON.stringify(listed.body)).not.toMatch(/nxt_|hash/i);
    expect(JSON.stringify(listed.body)).not.toContain(hashSecret(body.token));
    const wrong = await admin('DELETE', `/users/${adminId}/tokens/${body.accessToken.id}`);
    expect(wrong).toMatchObject(refused(404, 'token_not_found'));
    expect((await admin('DELETE', `/users/${id}/tokens/${body.accessToken.id}`)).status).toBe(204);
    expect((await withToken(server, body.token)('GET', '/auth/me')).status).toBe(401);
  });
});

describe('a database made before roles could be created', () => {
  it('keeps its accounts and tokens unrestricted, and grants the release to the provided roles only', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'nexum-test-'));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    const path = join(folder, 'nexum.db');
    const db = new DatabaseSync(path);
    migrate(db, MIGRATIONS.filter(({ version }) => version <= 4));
    db.exec(`
      INSERT INTO roles (id, name) VALUES ('mine', 'Mine');
      INSERT INTO role_permissions (role_id, permission) VALUES ('mine', 'devices.control');
      INSERT INTO users (id, username, display_name, role_id, password_hash, created_at) VALUES
        ('u1', 'boss', 'Boss', 'admin', '', 1), ('u2', 'sam', 'Sam', 'controller', '', 2);
      INSERT INTO access_tokens (id, user_id, name, token_hash, created_at)
        VALUES ('t1', 'u2', 'Phone', '${hashSecret('nxt_old')}', 3);
    `);
    db.close();

    const storage = openSqliteStorage(path);
    const accounts = new Accounts({ storage });
    const released = accounts.listRoles().map(({ id, provided, permissions }) => [id, provided, permissions.has('safety.release')]);
    expect(released).toEqual([
      ['admin', true, true],
      ['controller', true, true],
      ['viewer', true, false],
      ['mine', false, false],
    ]);
    const unrestricted = { devices: null, maxSensitivity: null, ceilings: [] };
    expect(accounts.listUsers()).toMatchObject([
      { username: 'boss', restrictions: unrestricted, expiresAt: null },
      { username: 'sam', restrictions: unrestricted, expiresAt: null },
    ]);
    const old = accounts.authenticateToken('nxt_old')!;
    expect(old).toMatchObject({ restrictions: unrestricted, expiresAt: null });
    expect([...old.permissions].sort()).toEqual([...accounts.listRoles()[1]!.permissions].sort());
    accounts.close();
    storage.close();
  });

  it('makes its tokens API tokens, with the list of what their owner holds then', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db, MIGRATIONS.filter(({ version }) => version <= 12));
    db.exec(`
      INSERT INTO users (id, username, display_name, role_id, password_hash, created_at) VALUES
        ('u1', 'boss', 'Boss', 'admin', '', 1), ('u2', 'sam', 'Sam', 'viewer', '', 2);
      INSERT INTO access_tokens (id, user_id, name, token_hash, created_at, permissions) VALUES
        ('t1', 'u1', 'All', 'a', 3, NULL), ('t2', 'u2', 'Phone', 'b', 3, NULL), ('t3', 'u1', 'Some', 'c', 3, '["safety.release"]');
    `);
    migrate(db, MIGRATIONS);
    const rows = db.prepare('SELECT kind, permissions FROM access_tokens ORDER BY id').all() as { kind: string; permissions: string }[];
    expect(rows.map(({ kind }) => kind)).toEqual(['api', 'api', 'api']);
    expect(rows.map(({ permissions }) => (JSON.parse(permissions) as string[]).sort())).toEqual([
      [...API_PERMISSIONS].sort(),
      ['devices.view', 'safety.stop', 'system.view'],
      ['safety.release'],
    ]);
    expect(() => db.exec("UPDATE access_tokens SET kind = 'other'")).toThrow('CHECK');
    db.close();
  });

  it('keeps the ceilings given before they could be dormant', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db, MIGRATIONS.filter(({ version }) => version <= 5));
    db.exec(`
      INSERT INTO users (id, username, display_name, role_id, password_hash, created_at) VALUES ('u', 'sam', 'Sam', 'viewer', '', 1);
      INSERT INTO entries (id, integration_id, title, data, discovered, created_at) VALUES ('e', 'fake', 'E', '{}', '[]', 1);
      INSERT INTO device_ids VALUES ('a', 'fake', 'one');
      INSERT INTO devices VALUES ('a', 'e', 'fake', 'one', 'a', '{}', 1);
      INSERT INTO user_ceilings VALUES ('u', 'a', 'level', 20);
    `);
    migrate(db, MIGRATIONS);
    db.exec("DELETE FROM entries WHERE id = 'e'");
    const rows = () => db.prepare('SELECT device_id, max, capability_gone FROM user_ceilings').all();
    expect(rows()).toEqual([{ device_id: 'a', max: 20, capability_gone: 0 }]);
    db.exec("DELETE FROM users WHERE id = 'u'");
    expect(rows()).toEqual([]);
    db.close();
  });
});

describe('what an account is restricted to', () => {
  const setLimits = async () => {
    const boxes = [new FakeBox({ key: 'a', name: 'a' }), new FakeBox({ key: 'b', name: 'b' })];
    const started = await startWithBoxes(boxes);
    server = started.server;
    admin = started.send;
    return { ...started, boxes };
  };
  const ceiling = (device: string, max: number, capability = 'level') => ({ device, capability, max });

  it('is checked against the devices', async () => {
    await setLimits();
    await admin('PUT', '/devices/a/limits/level', { max: 50 });
    const user = (restrictions: object) => admin('POST', '/users', { username: 'sam', role: 'viewer', password: PASSWORD, restrictions });
    for (const [wrong, code] of [
      [ceiling('a', 51), 'limit_out_of_range'],
      [ceiling('a', -1), 'limit_out_of_range'],
      [ceiling('b', 81), 'limit_out_of_range'],
      [ceiling('a', 1, 'nope'), 'unknown_capability'],
      [ceiling('a', 1, 'light'), 'not_limitable'],
    ] as const) {
      expect(await user({ ceilings: [wrong] }), JSON.stringify(wrong)).toMatchObject(refused(400, code));
    }
    // Twice the same: the lowest.
    const { body } = await user({ devices: ['a', 'a'], ceilings: [ceiling('a', 40), ceiling('a', 20)] });
    expect(body.restrictions).toEqual({ devices: ['a'], maxSensitivity: null, ceilings: [{ ...ceiling('a', 20), dormant: false }] });
    // A limit lowered since then does not prevent changing something else.
    await admin('PUT', '/devices/a/limits/level', { max: 10 });
    const again = { restrictions: { ...body.restrictions, maxSensitivity: 'high' } };
    expect((await admin('PATCH', `/users/${body.id}`, again)).body.restrictions).toMatchObject({ maxSensitivity: 'high' });
  });

  it('cannot be wider than that of whoever sets it', async () => {
    await setLimits();
    const restrictions = { devices: ['a'], ceilings: [ceiling('a', 20)] };
    const manager = await someone('manager', ['users.manage'], { restrictions });
    const create = (own: object) =>
      manager.send('POST', '/users', { username: 'guest', role: manager.role, password: PASSWORD, restrictions: own });
    for (const own of [{ devices: null }, { devices: ['b'] }, { devices: ['a', 'b'] }, { ceilings: [] }, { ceilings: [ceiling('a', 21)] }]) {
      expect(await create(own), JSON.stringify(own)).toMatchObject(refused(403, 'exceeds_own_rights'));
      expect(await manager.send('PATCH', `/users/${manager.id}`, { restrictions: own })).toMatchObject(refused(403, 'exceeds_own_rights'));
      expect(await manager.send('POST', '/auth/tokens', { kind: 'api', name: 'x', permissions: ['users.manage'], restrictions: own })).toMatchObject(refused(403, 'exceeds_own_rights'));
    }
    expect((await create({ devices: [], ceilings: [] })).status).toBe(201);
  });

  it('forgets a device that is removed, without ever meaning "all devices", and applies its ceiling again if it returns', async () => {
    const { entry } = await setLimits();
    const restrictions = { devices: ['a'], ceilings: [ceiling('a', 20)] };
    const guest = await someone('guest', ['devices.control', 'devices.view'], { restrictions });
    const free = await someone('free', ['devices.control', 'devices.view'], { restrictions: { ceilings: restrictions.ceilings } });
    const { body } = await guest.send('POST', '/auth/tokens', { kind: 'api', name: 'x', permissions: ['devices.view'] });
    expect((await admin('DELETE', `/entries/${entry.id}`)).status).toBe(204);
    const gone = { devices: [], maxSensitivity: null, ceilings: [{ ...ceiling('a', 20), dormant: true }] };
    expect((await guest.send('GET', '/auth/me')).body.restrictions).toEqual(gone);
    expect((await withToken(server, body.token)('GET', '/auth/me')).body.restrictions).toEqual(gone);
    // Sent back as they are, with something else.
    const again = await admin('PATCH', `/users/${guest.id}`, { restrictions: { ...gone, maxSensitivity: 'high' } });
    expect(again).toMatchObject({ status: 200, body: { restrictions: { ceilings: gone.ceilings } } });

    await admin('POST', '/flows', { integration: 'fake' });
    expect((await admin('GET', '/devices')).body).toHaveLength(2);
    const command = await guest.send('POST', '/devices/a/commands', { capability: 'light', value: true });
    expect(command).toMatchObject(refused(403, 'device_not_allowed'));
    expect((await free.send('GET', '/auth/me')).body.restrictions.ceilings).toEqual([{ ...ceiling('a', 20), dormant: false }]);
    expect((await free.send('GET', '/devices/a')).body.access.capabilities[0]).toMatchObject({ max: 20, maxFrom: 'account' });
  });

  /** Guest limited on both devices, whose box `a` then loses its capability. */
  const loseLevel = async () => {
    const { boxes } = await setLimits();
    const box = boxes[0]!;
    const restrictions = { ceilings: [ceiling('a', 20), ceiling('b', 20)] };
    const guest = await someone('guest', ['devices.view', 'devices.control'], { restrictions });
    const { body } = await guest.send('POST', '/auth/tokens', { kind: 'api', name: 'x', permissions: ['devices.view', 'devices.control'], restrictions: { ceilings: [ceiling('a', 5), ceiling('b', 20)] } });
    const lose = () => box.handle.describe({ ...box.descriptor, capabilities: [{ ...LEVEL, key: 'other' }] });
    const restore = () => {
      box.handle.describe(box.descriptor);
      box.handle.setAvailable({ capabilities: { level: 0 } });
    };
    lose();
    const drive = async (send: typeof admin | ReturnType<typeof withToken>) =>
      (await send('POST', '/devices/a/commands', { capability: 'level', value: 70 })).body as object;
    return { guest, token: withToken(server, body.token), tokenId: body.accessToken.id as string, lose, restore, drive };
  };
  const dormant = (max: number, isDormant = true) => ({ ...ceiling('a', max), dormant: isDormant });
  const other = { ...ceiling('b', 20), dormant: false };

  it('keeps the ceiling of a capability that is gone, dormant, until it returns', async () => {
    const { guest, token, tokenId, lose, restore, drive } = await loseLevel();
    const path = `/users/${guest.id}`;
    expect((await guest.send('GET', '/auth/me')).body.restrictions.ceilings).toEqual([dormant(20), other]);
    expect((await guest.send('GET', '/auth/tokens')).body[0].restrictions.ceilings).toEqual([dormant(5), other]);

    // An administrator manages the account as before, and what they were given is accepted back.
    const { restrictions, manageable } = (await admin('GET', path)).body;
    expect(manageable).toBe(true);
    for (const changes of [{ displayName: 'Guest' }, { restrictions }, { restrictions: { devices: ['a', 'b'] } }]) {
      const response = await admin('PATCH', path, changes);
      expect(response).toMatchObject({ status: 200, body: { restrictions: { ceilings: [dormant(20), other] } } });
    }
    const tokenRestrictions = { restrictions: { ceilings: [dormant(5), other] } };
    expect((await guest.send('PATCH', `/auth/tokens/${tokenId}`, tokenRestrictions)).status).toBe(200);
    // It cannot be checked, so it may only be lowered. A new one is refused, whatever it claims.
    const set = (max: number) => admin('PATCH', path, { restrictions: { ceilings: [dormant(max), other] } });
    expect(await set(30)).toMatchObject(refused(400, 'unknown_capability'));
    expect((await set(15)).body.restrictions.ceilings).toEqual([dormant(15), other]);
    const made = { ceilings: [{ ...ceiling('b', 1, 'nope'), dormant: true }] };
    expect(await admin('PATCH', path, { restrictions: made })).toMatchObject(refused(400, 'unknown_capability'));

    restore();
    expect((await guest.send('GET', '/auth/me')).body.restrictions.ceilings).toEqual([dormant(15, false), other]);
    expect(await drive(guest.send)).toMatchObject({ applied: 15, limitedBy: 'account' });
    expect(await drive(token)).toMatchObject({ applied: 5, limitedBy: 'token' });

    // Left out on purpose: forgotten.
    lose();
    expect((await admin('PATCH', path, { restrictions: { ceilings: [other] } })).body.restrictions.ceilings).toEqual([other]);
    restore();
    expect(await drive(guest.send)).toMatchObject({ applied: 70 });
  });

  it('passes a dormant ceiling on to whoever its holder creates, even left out', async () => {
    const { guest, token, tokenId, restore, drive } = await loseLevel();
    await admin('PATCH', `/roles/${guest.role}`, { permissions: ['devices.view', 'devices.control', 'users.manage'] });
    const restrictions = { ceilings: [other] };
    const made = await guest.send('POST', '/users', { username: 'friend', role: guest.role, password: PASSWORD, restrictions });
    expect(made).toMatchObject({ status: 201, body: { restrictions: { ceilings: [other, dormant(20)] }, manageable: true } });
    const changed = await guest.send('PATCH', `/auth/tokens/${tokenId}`, { restrictions });
    expect(changed.body.restrictions.ceilings).toEqual([other, dormant(20)]);
    // Nor can it be shed by its own holder.
    const self = await guest.send('PATCH', `/users/${guest.id}`, { restrictions });
    expect(self.body.restrictions.ceilings).toEqual([other, dormant(20)]);
    restore();
    const { cookie } = await browser(server)('POST', '/auth/login', { username: 'friend', password: PASSWORD });
    expect(await drive(browser(server, cookie))).toMatchObject({ applied: 20 });
    expect(await drive(token)).toMatchObject({ applied: 20 });
    expect(await drive(guest.send)).toMatchObject({ applied: 20 });
  });

  it('keeps ceilings in force while an integration is disabled', async () => {
    await setLimits();
    const guest = await someone('guest', ['devices.view'], { restrictions: { ceilings: [ceiling('a', 20)] } });
    await admin('PATCH', '/integrations/fake', { enabled: false });
    expect((await guest.send('GET', '/auth/me')).body.restrictions.ceilings).toEqual([dormant(20, false)]);
    // Still checked against what is known of the device.
    const token = await guest.send('POST', '/auth/tokens', { kind: 'api', name: 'x', permissions: ['devices.view'], restrictions: { ceilings: [ceiling('a', 5)] } });
    expect(token.status).toBe(201);
  });

  it('also covers configuring', async () => {
    const { entry } = await setLimits();
    await signInAs(server, 'viewer');
    const { send } = await someone('guest', ['devices.view', 'devices.configure', 'integrations.manage'], { restrictions: { devices: ['a'] } });
    for (const response of [
      await send('PATCH', '/devices/b', { name: 'Mine' }),
      await send('DELETE', '/devices/b'),
      await send('PUT', '/devices/b/limits/level', { max: 80 }),
      await send('PUT', '/devices/b/adjustments/level', { safeValue: 50 }),
      await send('PUT', '/devices/b/general-stop/lock', { keep: true }),
      // The same by another way.
      await send('DELETE', `/entries/${entry.id}`),
      await send('POST', `/entries/${entry.id}/reload`),
      await send('PATCH', '/integrations/fake', { enabled: false }),
    ]) {
      expect(response).toMatchObject(refused(403, 'device_not_allowed'));
    }
    expect((await send('PATCH', '/devices/a', { name: 'Mine' })).body).toMatchObject({ name: 'Mine', access: { configure: true } });
    expect((await send('GET', '/devices/b')).body).toMatchObject({ name: 'b', access: { configure: false } });
  });
});
