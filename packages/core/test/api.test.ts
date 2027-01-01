import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';
import { fastify } from 'fastify';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { installAccessControl } from '../src/access/guard.ts';
import { createKnownHosts } from '../src/access/hosts.ts';
import { isPermission } from '../src/access/permissions.ts';
import { hashSecret } from '../src/access/secrets.ts';
import { API_PERMISSIONS, browser, HOST, onboard, PASSWORD, signInAs, startTestServer, type TestServer } from './helpers.ts';

let server: TestServer;
beforeEach(async () => {
  server = await startTestServer();
});

describe('onboarding', () => {
  it('creates the first administrator once', async () => {
    const send = browser(server);
    expect((await send('GET', '/onboarding')).body).toEqual({ needed: true, networkName: { state: 'local_only', host: null } });

    const created = await send('POST', '/onboarding', { username: 'Boss', password: PASSWORD });
    expect(created.status).toBe(201);
    expect(created.body.user).toMatchObject({ username: 'Boss', displayName: 'Boss', role: 'admin' });
    expect(created.body.permissions).toContain('users.manage');
    expect((await browser(server, created.cookie)('GET', '/auth/me')).status).toBe(200);

    expect((await send('GET', '/onboarding')).body).toMatchObject({ needed: false });
    const again = await send('POST', '/onboarding', { username: 'other', password: PASSWORD });
    expect(again).toMatchObject({ status: 409, body: { error: { code: 'already_onboarded' } } });
  });

  it('lets only one of two simultaneous requests win', async () => {
    const send = browser(server);
    const results = await Promise.all(
      ['one', 'two'].map((username) => send('POST', '/onboarding', { username, password: PASSWORD })),
    );
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    expect(server.accounts.listUsers()).toHaveLength(1);
  });

  it('rejects weak or malformed input', async () => {
    const send = browser(server);
    for (const body of [
      { username: 'boss', password: 'short' },
      { username: 'not allowed', password: PASSWORD },
      { username: 'boss', password: PASSWORD, role: 'admin' },
      { username: 'boss' },
    ]) {
      expect(await send('POST', '/onboarding', body)).toMatchObject({
        status: 400,
        body: { error: { code: 'invalid_request' } },
      });
    }
  });
});

describe('sessions', () => {
  it('sign in with a protected cookie and out again', async () => {
    await onboard(server);
    const login = await browser(server)('POST', '/auth/login', { username: 'BOSS', password: PASSWORD });
    expect(login.status).toBe(200);
    expect(JSON.stringify(login.body)).not.toMatch(/hash|scrypt|nxs_/i);
    expect(login.cookies[0]).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/' });

    const send = browser(server, login.cookie);
    expect((await send('GET', '/auth/me')).body.user.username).toBe('boss');
    expect((await send('POST', '/auth/logout')).status).toBe(204);
    expect((await send('GET', '/auth/me')).status).toBe(401);
  });

  it('answer the same for an unknown user and a wrong password', async () => {
    await onboard(server);
    const send = browser(server);
    const unknown = await send('POST', '/auth/login', { username: 'nobody', password: PASSWORD });
    const wrong = await send('POST', '/auth/login', { username: 'boss', password: 'wrong password' });
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it('limit attempts, even parallel ones and with the right password', async () => {
    await onboard(server);
    const send = browser(server);
    const attempts = await Promise.all(
      Array.from({ length: 8 }, () => send('POST', '/auth/login', { username: 'boss', password: 'wrong one' })),
    );
    expect(attempts.filter((attempt) => attempt.status === 401)).toHaveLength(5);
    const blocked = await send('POST', '/auth/login', { username: 'boss', password: PASSWORD });
    expect(blocked).toMatchObject({ status: 429, body: { error: { code: 'too_many_attempts' } } });
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('refuse a disabled account', async () => {
    const boss = await onboard(server);
    const viewer = await signInAs(server, 'viewer');
    await browser(server, boss.cookie)('PATCH', `/users/${viewer.id}`, { disabled: true });
    expect((await browser(server, viewer.cookie)('GET', '/auth/me')).status).toBe(401);
    const login = await browser(server)('POST', '/auth/login', { username: 'viewer', password: PASSWORD });
    expect(login).toMatchObject({ status: 403, body: { error: { code: 'account_disabled' } } });
  });

  it('expire', async () => {
    const { cookie } = await onboard(server);
    const session = server.storage.sessions.findByTokenHash(
      hashSecret(cookie.split('=')[1]!),
    )!;
    server.storage.sessions.touch(session.id, 0, Date.now() - 1);
    expect((await browser(server, cookie)('GET', '/auth/me')).status).toBe(401);
  });
});

describe('requests from other sites', () => {
  it('cannot change anything with the cookie', async () => {
    const { cookie } = await onboard(server);
    const send = browser(server, cookie);
    const body = { kind: 'api', name: 'stolen', permissions: ['system.view'] };
    for (const origin of ['http://evil.test', 'null', `http://${HOST}.evil.test`]) {
      expect(await send('POST', '/auth/tokens', body, { origin })).toMatchObject({
        status: 403,
        body: { error: { code: 'bad_origin' } },
      });
    }
    const withoutOrigin = await server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/tokens',
      headers: { host: HOST, cookie },
      payload: body,
    });
    expect(withoutOrigin.statusCode).toBe(403);
    expect((await send('POST', '/auth/tokens', body)).status).toBe(201);
  });

  it('cannot sign in or onboard either', async () => {
    const response = await browser(server)(
      'POST',
      '/onboarding',
      { username: 'boss', password: PASSWORD },
      { origin: 'http://evil.test' },
    );
    expect(response.status).toBe(403);
  });
});

describe('access tokens', () => {
  it('authenticate without cookie or origin until revoked', async () => {
    const { cookie } = await onboard(server);
    const send = browser(server, cookie);
    const { body } = await send('POST', '/auth/tokens', { kind: 'api', name: 'Phone', permissions: API_PERMISSIONS });
    expect(body.accessToken).toMatchObject({ kind: 'api', name: 'Phone', lastUsedAt: null });

    const call = async (method: 'GET' | 'PATCH', url: string, token = body.token as string, payload?: object) => {
      const response = await server.app.inject({
        method,
        url: `/api/v1${url}`,
        headers: { authorization: `Bearer ${token}` },
        ...(payload && { payload }),
      });
      return response.statusCode;
    };
    expect(await call('GET', '/integrations')).toBe(200);
    expect(await call('PATCH', '/settings', body.token, { name: 'Made by a token' })).toBe(200);
    expect(await call('GET', '/integrations', 'nxt_wrong')).toBe(401);

    const [listed] = (await send('GET', '/auth/tokens')).body;
    expect(listed.lastUsedAt).toEqual(expect.any(String));
    expect(JSON.stringify(listed)).not.toContain(body.token);

    expect((await send('DELETE', `/auth/tokens/${listed.id}`)).status).toBe(204);
    expect(await call('GET', '/integrations')).toBe(401);
  });

  it('are ignored in the address, and a bad one never falls back to the cookie', async () => {
    const { cookie } = await onboard(server);
    const { body } = await browser(server, cookie)('POST', '/auth/tokens', { kind: 'api', name: 'Phone', permissions: ['devices.view'] });
    const url = `/auth/me?token=${body.token}&access_token=${body.token}`;
    expect((await browser(server)('GET', url)).status).toBe(401);
    expect((await browser(server, cookie)('GET', '/auth/me', undefined, { authorization: 'Bearer x' })).status).toBe(401);
  });

  it('of someone else cannot be revoked', async () => {
    const boss = await onboard(server);
    const viewer = await signInAs(server, 'viewer');
    const { body } = await browser(server, boss.cookie)('POST', '/auth/tokens', { kind: 'api', name: 'Phone', permissions: ['devices.view'] });
    const response = await browser(server, viewer.cookie)('DELETE', `/auth/tokens/${body.accessToken.id}`);
    expect(response.status).toBe(404);
  });
});

describe('own password', () => {
  it('needs the current one and ends other sessions', async () => {
    const { cookie } = await onboard(server);
    const other = await browser(server)('POST', '/auth/login', { username: 'boss', password: PASSWORD });
    const send = browser(server, cookie);
    const newPassword = 'another long password';

    expect(await send('PUT', '/auth/password', { currentPassword: 'wrong', newPassword })).toMatchObject({
      status: 403,
      body: { error: { code: 'wrong_password' } },
    });
    expect((await send('PUT', '/auth/password', { currentPassword: PASSWORD, newPassword })).status).toBe(204);
    expect((await send('GET', '/auth/me')).status).toBe(200);
    expect((await browser(server, other.cookie)('GET', '/auth/me')).status).toBe(401);
    const login = await browser(server)('POST', '/auth/login', { username: 'boss', password: newPassword });
    expect(login.status).toBe(200);
  });
});

describe('users', () => {
  it('are managed by an administrator', async () => {
    const { cookie } = await onboard(server);
    const send = browser(server, cookie);
    const input = { username: 'sam', displayName: 'Sam', role: 'viewer', password: PASSWORD };

    const created = await send('POST', '/users', input);
    expect(created).toMatchObject({ status: 201, body: { username: 'sam', role: 'viewer', disabled: false } });
    expect((await send('POST', '/users', { ...input, username: 'SAM' })).body.error.code).toBe('username_taken');
    expect((await send('POST', '/users', { ...input, username: 'x2', role: 'nope' })).body.error.code).toBe(
      'unknown_role',
    );

    const path = `/users/${created.body.id}`;
    expect((await send('PATCH', path, { role: 'controller' })).body.role).toBe('controller');
    expect((await send('GET', path)).body.role).toBe('controller');
    expect((await send('PATCH', path, {})).status).toBe(400);
    expect((await send('GET', '/users')).body).toHaveLength(2);
    expect((await send('DELETE', path)).status).toBe(204);
    expect((await send('GET', path)).status).toBe(404);
    expect((await send('GET', '/roles')).body).toHaveLength(3);
  });

  it('cannot be managed by a viewer or a controller', async () => {
    const boss = await onboard(server);
    for (const role of ['viewer', 'controller']) {
      const send = browser(server, (await signInAs(server, role)).cookie);
      for (const response of [
        await send('GET', '/users'),
        await send('GET', '/roles'),
        await send('POST', '/users', { username: 'x2', role: 'admin', password: PASSWORD }),
        await send('PATCH', `/users/${boss.id}`, { disabled: true }),
        await send('DELETE', `/users/${boss.id}`),
      ]) {
        expect(response).toMatchObject({ status: 403, body: { error: { code: 'forbidden' } } });
      }
      expect((await send('GET', '/system/info')).status).toBe(200);
    }
  });

  it('always include someone who can manage them', async () => {
    const { cookie, id } = await onboard(server);
    const send = browser(server, cookie);
    for (const response of [
      await send('DELETE', `/users/${id}`),
      await send('PATCH', `/users/${id}`, { disabled: true }),
      await send('PATCH', `/users/${id}`, { role: 'viewer' }),
    ]) {
      expect(response).toMatchObject({ status: 409, body: { error: { code: 'last_administrator' } } });
    }
    // Everything was rolled back, including the deletion.
    expect((await send('GET', '/auth/me')).body.user).toMatchObject({ role: 'admin', disabled: false });

    await signInAs(server, 'admin', 'second');
    expect((await send('DELETE', `/users/${id}`)).status).toBe(204);
  });

  it('whose password is reset lose their sessions and tokens', async () => {
    const boss = await onboard(server);
    const viewer = await signInAs(server, 'viewer');
    await browser(server, viewer.cookie)('POST', '/auth/tokens', { kind: 'api', name: 'Phone', permissions: ['devices.view'] });
    await browser(server, boss.cookie)('PATCH', `/users/${viewer.id}`, { password: 'a brand new one' });
    expect((await browser(server, viewer.cookie)('GET', '/auth/me')).status).toBe(401);
    expect(server.accounts.listAccessTokens(viewer.id)).toEqual([]);
  });
});

describe('every route', () => {
  /** Rebuilt from Fastify's own routing table rather than from what the access hook saw. */
  function listRoutes(): { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string }[] {
    const routes: ReturnType<typeof listRoutes> = [];
    const path: string[] = [];
    for (const line of server.app.printRoutes({ commonPrefix: false }).split('\n')) {
      const match = /^(.*?[└├]── )(\S+)(?: \((.+)\))?/.exec(line);
      if (!match) continue;
      const depth = match[1]!.length / 4 - 1;
      path.length = depth;
      path.push(match[2]!);
      for (const method of match[3]?.split(', ') ?? []) {
        if (method !== 'HEAD') routes.push({ method: method as 'GET', url: path.join('') });
      }
    }
    return routes;
  }

  const accessOf = (method: string, url: string) => server.routeAccess.get(`${method} ${url}`);

  it('declares who may use it, and only the expected ones are public', () => {
    const routes = listRoutes();
    expect(routes.length).toBeGreaterThanOrEqual(48);
    const declared = routes.map(({ method, url }) => {
      const access = accessOf(method, url);
      return { route: `${method} ${url}`, access };
    });
    for (const { route, access } of declared) {
      expect(access === 'public' || access === 'signed-in' || isPermission(access ?? ''), route).toBe(true);
    }
    expect(declared.filter(({ access }) => access === 'public').map(({ route }) => route).sort()).toEqual([
      'GET /api/v1/audio/shared/:key',
      'GET /api/v1/onboarding',
      'GET /api/v1/openapi.json',
      'GET /api/v1/ws',
      'POST /api/v1/auth/login',
      'POST /api/v1/onboarding',
    ]);
    // Anyone signed in may use these: the caller's own account, and the name of the installation.
    expect(declared.filter(({ access }) => access === 'signed-in').map(({ route }) => route).sort()).toEqual([
      'DELETE /api/v1/auth/tokens/:id',
      'DELETE /api/v1/mcp',
      'GET /api/v1/audio/streams/:id',
      'GET /api/v1/auth/me',
      'GET /api/v1/auth/tokens',
      'GET /api/v1/mcp',
      'GET /api/v1/settings',
      'PATCH /api/v1/audio/clients/:id',
      'PATCH /api/v1/auth/tokens/:id',
      'POST /api/v1/auth/logout',
      'POST /api/v1/auth/tokens',
      // Whoever may stop everything may stop one thing: checked inside.
      'POST /api/v1/automations/:id/stop',
      // Each tool asks for its own permission.
      'POST /api/v1/mcp',
      'PUT /api/v1/auth/password',
    ]);
  });

  it('that is not public refuses an anonymous request', async () => {
    for (const { method, url } of listRoutes()) {
      if (accessOf(method, url) === 'public') continue;
      const response = await server.app.inject({ method, url });
      expect(response.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it('must declare its access to be registered', () => {
    const app = fastify();
    installAccessControl(app, server.accounts, createKnownHosts());
    expect(() => app.get('/forgotten', () => 'x')).toThrow('does not declare its access');
    expect(() => app.get('/typo', { config: { access: 'users.mange' as never } }, () => 'x')).toThrow();
    expect(() => app.get('/ok', { config: { access: 'public' } }, () => 'x')).not.toThrow();
  });
});

describe('API description and errors', () => {
  it('documents the routes and what they require', async () => {
    const { body } = await browser(server)('GET', '/openapi.json');
    expect(body.openapi).toBe('3.1.0');
    expect(body.paths['/api/v1/users'].post).toMatchObject({ 'x-access': 'users.manage' });
    expect(body.paths['/api/v1/auth/login'].post.security).toEqual([]);
    expect(body.paths['/api/v1/ws']).toBeUndefined();
  });

  it('uses one error shape', async () => {
    const send = browser(server);
    expect(await send('GET', '/nope')).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } });
    const malformed = await server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: '{',
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toEqual({ error: { code: 'invalid_request', message: expect.any(String) } });
  });
});

describe('web interface', () => {
  const page = '<!doctype html><title>page</title>';
  const script = 'console.log("hello")';

  async function startWithInterface() {
    const root = mkdtempSync(join(tmpdir(), 'nexum-test-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'assets'));
    writeFileSync(join(root, 'index.html'), page);
    writeFileSync(join(root, 'assets/app-abc.js'), script);
    writeFileSync(join(root, 'assets/app-abc.js.br'), brotliCompressSync(script));
    const { app } = await startTestServer({ interfacePath: root });
    return (url: string, headers = {}) => app.inject({ url, headers });
  }

  it('serves pages for client-side routes, never in place of the API or a missing file', async () => {
    const get = await startWithInterface();
    for (const url of ['/', '/index.html', '/settings/users', '/apiary']) {
      const response = await get(url);
      expect(response.body, url).toBe(page);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['content-security-policy']).toContain("default-src 'self'");
    }
    for (const url of ['/api', '/api/v1/nope', '/api/v2/users', '/gone.js', '/..%2f..%2fpackage.json']) {
      const response = await get(url);
      expect(response.statusCode, url).toBe(404);
      expect(response.json().error.code).toBe('not_found');
    }
  });

  it('tells a page left open during an update that its files are gone', async () => {
    const get = await startWithInterface();
    const response = await get('/assets/gone.js');
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('page_file_gone');
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('serves hashed files compressed and cached for good', async () => {
    const get = await startWithInterface();
    const plain = await get('/assets/app-abc.js');
    expect(plain.body).toBe(script);
    expect(plain.headers['cache-control']).toContain('immutable');

    const compressed = await get('/assets/app-abc.js', { 'accept-encoding': 'gzip, br' });
    expect(compressed.headers['content-encoding']).toBe('br');
    expect(compressed.headers['content-type']).toMatch(/javascript/);
    expect(compressed.headers.vary).toBe('accept-encoding');
    expect(brotliDecompressSync(compressed.rawPayload).toString()).toBe(script);
  });
});

describe('the name the server is reached by', () => {
  const onboardAt = (host: string) =>
    server.app.inject({
      method: 'POST',
      url: '/api/v1/onboarding',
      headers: { host, origin: `http://${host}` },
      payload: { username: 'boss', password: PASSWORD },
    });

  it('must be one the server has: a page that points its own name here gets nothing', async () => {
    for (const host of ['evil.example', 'evil.example:8642', 'localhost.evil.example', 'localhost@evil.example']) {
      const response = await onboardAt(host);
      expect(response.statusCode, host).toBeGreaterThanOrEqual(400);
      expect(['unknown_host', 'invalid_host'], host).toContain(response.json().error.code);
    }
    expect(server.accounts.needsOnboarding()).toBe(true);

    const page = await server.app.inject({ url: '/', headers: { host: 'evil.example' } });
    expect(page.statusCode).toBe(403);
    expect(page.json().error.message).toContain('NEXUM_ALLOWED_HOSTS');
    const missing = await server.app.inject({ url: '/api/v1/nope', headers: { host: 'evil.example' } });
    expect(missing.statusCode).toBe(403);
  });

  it('may be an address, the machine, or a configured name', async () => {
    const machine = hostname();
    for (const host of [
      '192.168.1.20:8642',
      '127.0.0.1',
      '[::1]:8642',
      '[fe80::1]',
      'localhost:8642',
      'LOCALHOST',
      'localhost.',
      machine,
      `${machine.toUpperCase()}.local:8642`,
      'Nexum.Test:8642',
    ]) {
      const response = await server.app.inject({ url: '/api/v1/onboarding', headers: { host } });
      expect(response.statusCode, host).toBe(200);
    }
    expect((await onboardAt(HOST)).statusCode).toBe(201);
  });
});
