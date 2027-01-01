import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Capability } from '@nexumplus/sdk';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Value } from 'typebox/value';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { MCP_PERMISSIONS, PERMISSIONS, type Permission } from '../src/access/permissions.ts';
import { DESCRIPTOR, DOSE, FakeBox, REARM, startWithBoxes } from './fake-integration.ts';
import { API_PERMISSIONS, browser, connect, HOST, ORIGIN, signInAs, withToken } from './helpers.ts';

const LOCK: Capability = { key: 'lock', name: 'Lock', kind: 'toggle', role: 'lock', sensitivity: 'critical', safeValue: false, limits: { maxActiveMs: null }, linkLoss: 'keeps' };
const TEXT: Capability = { key: 'label', name: 'Label', kind: 'text', role: 'other', sensitivity: 'none', safeValue: null, maxLength: 20 };
const MODE: Capability = { key: 'mode', name: 'Mode', kind: 'choice', role: 'mode', sensitivity: 'low', safeValue: null, options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] };

const STATELESS = '2026-07-28';
const READ: Permission[] = ['devices.view'];
const DRIVE: Permission[] = ['devices.view', 'devices.control'];

/** What a client reads without knowing its shape. */
type Json = Record<string, unknown>;

interface TokenOptions {
  kind?: 'api' | 'mcp';
  permissions?: Permission[];
  restrictions?: object;
  expiresAt?: string;
}
interface ToolAnswer {
  content: { type: string; text: string }[];
  structuredContent?: Json;
  isError?: boolean;
}

afterEach(() => vi.useRealTimers());

async function setUp({ isOn = true, more = [] }: { isOn?: boolean; more?: Capability[] } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'nexum-mcp-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  const box = new FakeBox({ capabilities: [...DESCRIPTOR.capabilities!, LOCK, TEXT, MODE, ...more] });
  // Mandatory with something sensitive that has no safe value.
  if (more.length > 0) box.stop = async () => 'confirmed';
  const other = new FakeBox({ key: 'two', name: 'Other box' });
  const started = await startWithBoxes([box, other], { history: { path: join(folder, 'history.db') } });
  const { server, send, entry } = started;
  box.handle.setAvailable({ attributes: { battery: 50 }, capabilities: { level: 0, light: false, lock: false, label: '', mode: 'a' } });
  other.handle.setAvailable({ attributes: { battery: 50 }, capabilities: { level: 0, light: false } });
  if (isOn) expect((await send('PATCH', '/mcp/settings', { enabled: true })).status).toBe(200);

  const createToken = async (options: TokenOptions = {}, as = send) => {
    const { status, body } = await as('POST', '/auth/tokens', { kind: 'mcp', name: 'Assistant', permissions: [...MCP_PERMISSIONS], ...options });
    expect(status).toBe(201);
    return { secret: body.token as string, id: body.accessToken.id as string };
  };
  const post = async (body: unknown, headers: Record<string, string> = {}) => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/v1/mcp',
      headers: { host: HOST, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      payload: typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: response.statusCode, headers: response.headers, raw: response.body, body: response.body ? response.json() : undefined };
  };
  /** A client of the revision most have today. */
  const assistant = async (options: TokenOptions = {}) => {
    const { secret, id } = await createToken(options);
    const headers = { authorization: `Bearer ${secret}`, 'mcp-protocol-version': '2025-11-25' };
    const ask = (method: string, params: object = {}) => post({ jsonrpc: '2.0', id: 1, method, params }, headers);
    return {
      id,
      secret,
      ask,
      tools: async () => (await ask('tools/list')).body.result.tools as { name: string; inputSchema: Json; outputSchema: Json }[],
      call: async (name: string, input: object = {}) => {
        const { status, body } = await ask('tools/call', { name, arguments: input });
        expect(status).toBe(200);
        if (!body.result) throw new Error(JSON.stringify(body));
        return body.result as ToolAnswer;
      },
    };
  };
  const lines = async () => (await send('GET', '/log')).body.lines as Record<string, unknown>[];
  return { ...started, box, other, otherId: entry.devices.find((id) => id !== 'fake_box')!, createToken, post, assistant, lines };
}

const names = (tools: { name: string }[]) => tools.map(({ name }) => name);
const errorOf = ({ isError, content, structuredContent }: ToolAnswer) => {
  expect(isError).toBe(true);
  expect(structuredContent).toBeUndefined();
  return JSON.parse(content[0]!.text).error as { code: string; message: string };
};

describe('the way in', () => {
  const PING = { jsonrpc: '2.0', id: 1, method: 'ping' };

  it('is closed until someone who manages the system opens it', async () => {
    const { send, server, post, createToken } = await setUp({ isOn: false });
    const { secret } = await createToken();
    const headers = { authorization: `Bearer ${secret}` };
    expect((await send('GET', '/mcp/settings')).body).toEqual({ enabled: false });
    for (const method of ['initialize', 'server/discover', 'tools/list', 'ping']) {
      expect(await post({ jsonrpc: '2.0', id: 1, method }, headers)).toMatchObject({ status: 403, body: { error: { code: 'mcp_disabled' } } });
    }
    expect((await server.app.inject({ url: '/api/v1/mcp', headers: { host: HOST, ...headers } })).statusCode).toBe(403);

    const controller = browser(server, (await signInAs(server, 'controller')).cookie);
    expect((await controller('GET', '/mcp/settings')).status).toBe(403);
    expect((await controller('PATCH', '/mcp/settings', { enabled: true })).status).toBe(403);

    expect((await send('PATCH', '/mcp/settings', { enabled: true })).body).toEqual({ enabled: true });
    expect((await post(PING, headers)).body).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
    await send('PATCH', '/mcp/settings', { enabled: false });
    expect((await post(PING, headers)).status).toBe(403);
  });

  it('asks for an access token, and does not look at a session', async () => {
    const { post, cookie, server } = await setUp();
    for (const headers of [{}, { cookie, origin: ORIGIN }, { cookie }, { authorization: 'Bearer nothing' }]) {
      const answer = await post(PING, headers as Record<string, string>);
      expect(answer).toMatchObject({ status: 401, body: { error: { code: 'unauthenticated' } } });
      expect(answer.headers['www-authenticate']).toBe('Bearer');
    }
    const read = await server.app.inject({ url: '/api/v1/mcp', headers: { host: HOST, cookie } });
    expect(read.statusCode).toBe(401);
  });

  it('is for MCP tokens only, which open nothing else', async () => {
    const { server, post, createToken, lines } = await setUp();
    const [api, mcp] = [await createToken({ kind: 'api', permissions: API_PERMISSIONS }), await createToken()];
    expect(await post(PING, { authorization: `Bearer ${api.secret}` })).toMatchObject({ status: 403, body: { error: { code: 'api_token_not_for_mcp' } } });

    const token = withToken(server, mcp.secret);
    for (const [method, path, body] of [
      ['GET', '/devices'],
      ['GET', '/auth/me'],
      ['GET', '/mcp/settings'],
      ['GET', '/users'],
      ['POST', '/auth/logout'],
      ['POST', '/safety/stop'],
      ['POST', '/safety/release'],
      ['POST', '/devices/fake_box/commands', { capability: 'level', value: 1 }],
    ] as const) {
      expect(await token(method, path, body), path).toMatchObject({ status: 403, body: { error: { code: 'mcp_token_only' } } });
    }
    await vi.waitFor(async () => expect(await lines()).toContainEqual(expect.objectContaining({ tokenId: mcp.id, outcome: 'refused', code: 'mcp_token_only' })));

    await server.app.listen({ host: '127.0.0.1', port: 0 });
    const client = await connect(server);
    client.send({ id: 1, type: 'auth', token: mcp.secret });
    expect(await client.next()).toMatchObject({ id: 1, ok: false, error: { code: 'mcp_token_only' } });
    expect(await client.closed).toBe(4401);
    expect((await post(PING, { authorization: `Bearer ${mcp.secret}` })).status).toBe(200);
  });

  it('closes at once to a token that is revoked, or has expired', async () => {
    const { post, send, createToken } = await setUp();
    const [revoked, expiring] = [await createToken(), await createToken({ expiresAt: new Date(Date.now() + 60_000).toISOString() })];
    const ping = ({ secret }: { secret: string }) => post(PING, { authorization: `Bearer ${secret}` });
    expect([(await ping(revoked)).status, (await ping(expiring)).status]).toEqual([200, 200]);
    await send('DELETE', `/auth/tokens/${revoked.id}`);
    expect(await ping(revoked)).toMatchObject({ status: 401, headers: { 'www-authenticate': 'Bearer' } });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
    expect(await ping(expiring)).toMatchObject({ status: 401, headers: { 'www-authenticate': 'Bearer' }, body: { error: { code: 'token_expired' } } });
  });

  it('refuses the pages of other sites even with a token, and other hosts', async () => {
    const { post, createToken } = await setUp();
    const authorization = `Bearer ${(await createToken()).secret}`;
    expect((await post(PING, { authorization, origin: ORIGIN })).status).toBe(200);
    for (const origin of ['http://evil.test', 'null']) {
      expect(await post(PING, { authorization, origin })).toMatchObject({ status: 403, body: { error: { code: 'bad_origin' } } });
    }
    expect((await post(PING, { authorization, host: 'evil.test' })).status).toBeGreaterThanOrEqual(400);
  });

  it('has no stream and no session', async () => {
    const { server, createToken } = await setUp();
    const headers = { host: HOST, authorization: `Bearer ${(await createToken()).secret}` };
    for (const method of ['GET', 'DELETE'] as const) {
      const answer = await server.app.inject({ method, url: '/api/v1/mcp', headers });
      expect(answer.statusCode).toBe(405);
      expect(answer.headers.allow).toBe('POST');
    }
  });

  it('is described as one for access tokens', async () => {
    const { send } = await setUp();
    const { paths } = (await send('GET', '/openapi.json')).body;
    expect(paths['/api/v1/mcp'].post).toMatchObject({ 'x-access': 'signed-in', 'x-token-only': 'mcp', security: [{ mcpToken: [] }] });
    expect(Object.keys(paths['/api/v1/mcp'])).toEqual(['post']);
    expect(paths['/api/v1/mcp/settings'].patch).toMatchObject({ 'x-access': 'system.manage' });
  });
});

describe('the protocol', () => {
  it('agrees on a revision during the handshake', async () => {
    const { post, createToken } = await setUp();
    const authorization = `Bearer ${(await createToken()).secret}`;
    const agree = async (protocolVersion: unknown) =>
      (await post({ jsonrpc: '2.0', id: 'a', method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 't', version: '1' } } }, { authorization })).body as {
        result: Json;
        error: { code: number };
      };
    for (const version of ['2025-11-25', '2025-06-18', '2025-03-26']) {
      expect(await agree(version)).toMatchObject({ id: 'a', result: { protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'nexum-plus' } } });
    }
    for (const version of ['2024-11-05', '1999-01-01', STATELESS]) expect((await agree(version)).result.protocolVersion).toBe('2025-11-25');
    expect((await agree(undefined)).error.code).toBe(-32602);
    const notified = await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, { authorization, 'mcp-protocol-version': '2025-11-25' });
    expect(notified).toMatchObject({ status: 202, raw: '' });
  });

  it('refuses a revision it does not know, afterwards', async () => {
    const { post, createToken } = await setUp();
    const authorization = `Bearer ${(await createToken()).secret}`;
    const answer = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { authorization, 'mcp-protocol-version': '1999-01-01' });
    expect(answer).toMatchObject({ status: 400, body: { id: 1, error: { code: -32022, data: { requested: '1999-01-01' } } } });
    expect(answer.body.error.data.supported).toEqual([STATELESS, '2025-11-25', '2025-06-18', '2025-03-26']);
  });

  it('follows the revision without a handshake', async () => {
    const { post, createToken } = await setUp();
    const authorization = `Bearer ${(await createToken({ permissions: READ })).secret}`;
    const _meta = { 'io.modelcontextprotocol/protocolVersion': STATELESS, 'io.modelcontextprotocol/clientCapabilities': {} };
    const ask = (method: string, params: object = {}, headers: Record<string, string> = {}, meta: object = _meta) =>
      post({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: meta } }, { authorization, 'mcp-protocol-version': STATELESS, 'mcp-method': method, ...headers });

    const found = await ask('server/discover');
    expect(found).toMatchObject({
      status: 200,
      body: { result: { resultType: 'complete', capabilities: { tools: {} }, ttlMs: 0, cacheScope: 'private', _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'nexum-plus' } } } },
    });
    expect(found.body.result.supportedVersions).toContain(STATELESS);
    expect((await ask('tools/list')).body.result).toMatchObject({ resultType: 'complete', ttlMs: 0, cacheScope: 'private' });
    const call = { name: 'list_devices', arguments: {} };
    expect((await ask('tools/call', call, { 'mcp-name': 'list_devices' })).body.result).toMatchObject({ resultType: 'complete', isError: false });
    const encoded = `=?base64?${Buffer.from('list_devices').toString('base64')}?=`;
    expect((await ask('tools/call', call, { 'mcp-name': encoded })).status).toBe(200);

    for (const refused of [
      await ask('tools/call', call),
      await ask('tools/call', call, { 'mcp-name': 'get_device' }),
      await ask('tools/list', {}, { 'mcp-method': 'tools/call' }),
      await ask('tools/list', {}, { 'mcp-protocol-version': '2025-11-25' }),
    ]) {
      expect(refused).toMatchObject({ status: 400, body: { id: 1, error: { code: -32020 } } });
    }
    const { 'io.modelcontextprotocol/protocolVersion': version } = _meta;
    expect(await ask('tools/list', {}, {}, { 'io.modelcontextprotocol/protocolVersion': version })).toMatchObject({ status: 400, body: { error: { code: -32602 } } });
    expect(await ask('tools/list', {}, {}, {})).toMatchObject({ status: 400, body: { error: { code: -32602 } } });
    for (const gone of ['initialize', 'ping', 'resources/list']) expect(await ask(gone)).toMatchObject({ status: 404, body: { error: { code: -32601 } } });
  });

  it('takes batches in the only revision that has them', async () => {
    const { post, createToken } = await setUp();
    const authorization = `Bearer ${(await createToken({ permissions: READ })).secret}`;
    const ping = (id: number) => ({ jsonrpc: '2.0', id, method: 'ping' });
    const note = { jsonrpc: '2.0', method: 'notifications/initialized' };
    const many = await post([ping(1), note, { jsonrpc: '2.0', id: 2, method: 'nothing' }, 5, { ...ping(3), method: 'initialize' }], { authorization });
    expect(many.status).toBe(200);
    expect((many.body as { id?: number; error?: { code: number } }[]).map(({ id, error }) => [id, error?.code])).toEqual([[1, undefined], [2, -32601], [undefined, -32600], [3, -32600]]);
    expect(await post([note], { authorization })).toMatchObject({ status: 202, raw: '' });
    for (const batch of [[], Array.from({ length: 51 }, (_, id) => ping(id))]) expect((await post(batch, { authorization })).status).toBe(400);
    expect(await post([ping(1)], { authorization, 'mcp-protocol-version': '2025-06-18' })).toMatchObject({ status: 400, body: { error: { code: -32600 } } });

    // It knows neither of these.
    const { tools } = (await post({ ...ping(1), method: 'tools/list' }, { authorization })).body.result;
    expect(tools[0]).not.toHaveProperty('outputSchema');
    const called = await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_devices' } }, { authorization });
    expect(called.body.result).not.toHaveProperty('structuredContent');
    expect(JSON.parse(called.body.result.content[1].text).devices).toHaveLength(2);
  });

  it('tells what is wrong with a message', async () => {
    const { post, assistant } = await setUp();
    const { secret, ask } = await assistant();
    const headers = { authorization: `Bearer ${secret}` };
    expect(await post('{ not json', headers)).toMatchObject({ status: 400, body: { jsonrpc: '2.0', error: { code: -32700 } } });
    expect(await post('', headers)).toMatchObject({ status: 400, body: { error: { code: -32700 } } });
    for (const message of [{ id: 1, method: 'ping' }, { jsonrpc: '2.0', id: null, method: 'ping' }, { jsonrpc: '2.0', id: 1.5, method: 'ping' }, { jsonrpc: '2.0', id: 1 }, 'text', null]) {
      expect(await post(JSON.stringify(message), headers), JSON.stringify(message)).toMatchObject({ status: 400, body: { error: { code: -32600 } } });
    }
    expect((await ask('nothing')).body.error.code).toBe(-32601);
    expect((await ask('tools/call', { name: 'nothing' })).body.error).toMatchObject({ code: -32602, message: 'Unknown tool: nothing' });
    expect((await ask('tools/call')).body.error.code).toBe(-32602);
    expect((await post({ jsonrpc: '2.0', id: 4, result: {} }, headers)).status).toBe(202);
  });
});

describe('the tools', () => {
  it('are those the token gives, at that moment', async () => {
    const { assistant, send } = await setUp();
    const reader = await assistant({ permissions: READ });
    expect(names(await reader.tools())).toEqual(['list_devices', 'get_device', 'list_automations', 'get_automation']);
    expect(errorOf(await reader.call('set_capability', { device: 'fake_box', capability: 'level', value: 1 }))).toMatchObject({ code: 'forbidden' });
    for (const [permission, given] of [
      ['safety.stop', ['stop_everything', 'get_stop_state', 'stop_automation']],
      ['automations.start', ['start_automation', 'stop_automation']],
      ['history.view', ['read_log']],
      ['devices.control', ['set_capability', 'start_pattern', 'end_pattern']],
    ] as const) {
      expect(names(await (await assistant({ permissions: [permission] })).tools()), permission).toEqual(given);
    }

    const driver = await assistant({ permissions: DRIVE });
    expect(names(await driver.tools())).toContain('set_capability');
    expect((await send('PATCH', `/auth/tokens/${driver.id}`, { permissions: READ })).status).toBe(200);
    expect(names(await driver.tools())).not.toContain('set_capability');
    expect(errorOf(await driver.call('set_capability', { device: 'fake_box', capability: 'level', value: 1 }))).toMatchObject({ code: 'forbidden' });
  });

  it('ask for nothing an MCP token cannot hold, and it can hold nothing else', async () => {
    const { send, createToken } = await setUp();
    for (const permission of PERMISSIONS.filter((one) => !MCP_PERMISSIONS.has(one))) {
      const answer = await send('POST', '/auth/tokens', { kind: 'mcp', name: 'x', permissions: ['devices.view', permission] });
      expect(answer, permission).toMatchObject({ status: 400, body: { error: { code: 'permission_not_for_mcp' } } });
    }
    const { id } = await createToken({ permissions: READ });
    expect(await send('PATCH', `/auth/tokens/${id}`, { permissions: ['safety.release'] })).toMatchObject({ status: 400, body: { error: { code: 'permission_not_for_mcp' } } });
  });

  it('give no more to a token whose row was tampered with', async () => {
    const { server, assistant, send } = await setUp();
    const { id, secret, tools, call } = await assistant({ permissions: ['safety.stop'] });
    const before = server.storage.accessTokens.get(id)!;
    server.storage.accessTokens.update({ ...before, permissions: ['safety.stop', 'safety.release', 'automations.manage'] });
    expect((await send('GET', '/auth/tokens')).body[0].effective.permissions).toEqual(['safety.stop']);
    await call('stop_everything');
    expect(names(await tools())).toEqual(['stop_everything', 'get_stop_state', 'stop_automation']);
    expect((await withToken(server, secret)('POST', '/safety/release')).status).toBe(403);
    expect(() => server.generalStop.release(server.accounts.authenticateToken(secret)!)).toThrow('safety.release');
    expect((await send('GET', '/safety')).body).toMatchObject({ active: true });
  });

  it('never release the stop nor change what people set, whatever the token holds', async () => {
    const { assistant } = await setUp();
    const { tools, call } = await assistant();
    expect(names(await tools())).toEqual([
      'list_devices',
      'get_device',
      'set_capability',
      'start_pattern',
      'end_pattern',
      'stop_everything',
      'get_stop_state',
      'list_automations',
      'get_automation',
      'start_automation',
      'stop_automation',
      'read_log',
    ]);
    await expect(call('release_stop')).rejects.toThrow('Unknown tool');
  });

  it('are described in full, and answer what they describe', async () => {
    const { assistant, send, otherId } = await setUp();
    const { tools, call } = await assistant();
    await send('POST', '/automations', { name: 'Auto', text: 'actions: [{ wait: 1h }]' });
    const { revision } = (await send('GET', '/automations/auto')).body;
    const level = { device: 'fake_box', capability: 'level' };
    const calls: [string, object?][] = [
      ['list_devices'],
      ['get_device', { device: 'fake_box' }],
      ['get_device', { device: otherId }],
      ['set_capability', { ...level, value: 3 }],
      ['set_capability', { device: 'fake_box', capability: 'beep' }],
      ['start_pattern', { ...level, pattern: { points: [{ atMs: 0, value: 1 }, { atMs: 1_000, value: 5 }], loop: true } }],
      ['list_devices'],
      ['end_pattern', level],
      ['list_automations'],
      ['get_automation', { automation: 'auto' }],
      ['start_automation', { automation: 'auto', revision }],
      ['get_automation', { automation: 'auto' }],
      ['stop_automation', { automation: 'auto' }],
      ['get_automation', { automation: 'auto' }],
      ['get_stop_state'],
      ['read_log'],
      ['stop_everything'],
      ['get_stop_state'],
    ];
    const described = await tools();
    expect(new Set(calls.map(([name]) => name))).toEqual(new Set(names(described)));
    for (const { inputSchema, outputSchema } of described) {
      expect(inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      expect(outputSchema).toMatchObject({ type: 'object' });
    }
    for (const [name, input] of calls) {
      const { isError, structuredContent, content } = await call(name, input);
      expect(isError, `${name}: ${content[0]!.text}`).toBe(false);
      const { outputSchema } = described.find((tool) => tool.name === name)!;
      expect([...Value.Errors(outputSchema, structuredContent)], name).toEqual([]);
      expect(JSON.parse(content[1]!.text)).toEqual(structuredContent);
    }
  });

  it('say which arguments are wrong', async () => {
    const { assistant } = await setUp();
    const { call } = await assistant();
    for (const [name, input] of [
      ['set_capability', { device: 'fake_box' }],
      ['list_devices', { extra: true }],
      ['read_log', { limit: 500 }],
      ['start_automation', { automation: 'auto' }],
    ] as const) {
      expect(errorOf(await call(name, input)), name).toMatchObject({ code: 'invalid_request' });
    }
    expect(errorOf(await call('get_device', { device: 'nothing' }))).toMatchObject({ code: 'unknown_device' });
  });
});

describe('devices', () => {
  it('are shown with what this token may do, and why not', async () => {
    const { assistant, other, otherId } = await setUp();
    other.handle.setUnavailable();
    const { call } = await assistant({
      permissions: DRIVE,
      restrictions: { devices: ['fake_box'], maxSensitivity: 'high', ceilings: [{ device: 'fake_box', capability: 'level', max: 30 }] },
    });
    const { devices } = (await call('list_devices')).structuredContent as { devices: { id: string; capabilities: { key: string }[] }[] };
    const [box, second] = ['fake_box', otherId].map((id) => devices.find((device) => device.id === id)!);
    const find = (key: string) => box!.capabilities.find((capability) => capability.key === key);
    expect(box).toMatchObject({ name: 'Fake box', available: true });
    expect(find('level')).toMatchObject({ kind: 'level', min: 0, max: 100, step: 1, value: 0, safeValue: 0, sensitivity: 'high', drivable: true, refusal: null, ceiling: { max: 30, from: 'token' } });
    expect(find('lock')).toMatchObject({ drivable: false, refusal: 'sensitivity_too_high', ceiling: null });
    expect(find('mode')).toMatchObject({ options: [{ value: 'a' }, { value: 'b' }], value: 'a' });
    expect(second).toMatchObject({ available: false });
    expect(second!.capabilities[0]).toMatchObject({ drivable: false, refusal: 'device_not_allowed' });
    expect((await call('get_device', { device: 'fake_box' })).structuredContent).toMatchObject({ attributes: [{ key: 'battery', value: 50, unit: '%' }] });
  });

  it('are driven within the rights, under the name of the token', async () => {
    const { assistant, box, lines, userId } = await setUp();
    const { call, id } = await assistant({ permissions: DRIVE });
    const done = await call('set_capability', { device: 'fake_box', capability: 'level', value: 20 });
    expect(done.structuredContent).toMatchObject({ requested: 20, applied: 20, limited: false, limitedBy: null, delivery: 'confirmed', reason: null });
    expect(box.sent).toEqual([{ capability: 'level', value: 20 }]);
    expect((await lines())[0]).toMatchObject({ kind: 'command', deviceId: 'fake_box', capability: 'level', by: 'token', accountId: userId, tokenId: id, tokenName: 'Assistant' });
  });

  it('get no more than the ceiling, and the answer says so', async () => {
    const { assistant, box } = await setUp();
    const limited = await assistant({ permissions: DRIVE, restrictions: { ceilings: [{ device: 'fake_box', capability: 'level', max: 30 }] } });
    const lowered = await limited.call('set_capability', { device: 'fake_box', capability: 'level', value: 95 });
    expect(lowered.structuredContent).toMatchObject({ requested: 95, applied: 30, limited: true, limitedBy: 'token', reason: 'Lowered to the ceiling of this access token' });
    expect(lowered.content[0]!.text).toContain('95 requested, 30 applied');
    const free = await assistant({ permissions: DRIVE });
    expect((await free.call('set_capability', { device: 'fake_box', capability: 'level', value: 95 })).structuredContent).toMatchObject({ applied: 80, limitedBy: 'device' });
    expect(box.sent.map(({ value }) => value)).toEqual([30, 80]);
  });

  it('that are not given, or too sensitive, are refused and logged', async () => {
    const { assistant, box, other, otherId, lines } = await setUp();
    const { call, id } = await assistant({ permissions: DRIVE, restrictions: { devices: ['fake_box'], maxSensitivity: 'high' } });
    expect(errorOf(await call('set_capability', { device: otherId, capability: 'level', value: 5 }))).toMatchObject({ code: 'device_not_allowed' });
    expect(errorOf(await call('set_capability', { device: 'fake_box', capability: 'lock', value: true }))).toMatchObject({ code: 'sensitivity_too_high' });
    const reader = await assistant({ permissions: READ });
    await reader.call('set_capability', { device: 'fake_box', capability: 'level', value: 5 });
    expect([...box.sent, ...other.sent]).toEqual([]);
    expect((await lines()).slice(0, 3)).toMatchObject([
      { outcome: 'refused', code: 'forbidden', tokenId: reader.id },
      { outcome: 'refused', code: 'sensitivity_too_high', tokenId: id },
      { outcome: 'refused', code: 'device_not_allowed', tokenId: id },
    ]);
  });

  it('keep for a person what is theirs alone, whatever the token holds', async () => {
    const { assistant, box, lines } = await setUp({ more: [REARM, DOSE] });
    const { call, id } = await assistant({ permissions: DRIVE });
    const { devices } = (await call('list_devices')).structuredContent as { devices: { capabilities: { key: string }[] }[] };
    const full = (await call('get_device', { device: 'fake_box' })).structuredContent as { capabilities: { key: string }[] };
    for (const { capabilities } of [devices[0]!, full]) {
      expect(capabilities.find(({ key }) => key === 'rearm')).toMatchObject({ isPersonOnly: true, drivable: false, refusal: 'person_only' });
      expect(capabilities.find(({ key }) => key === 'level')).not.toHaveProperty('isPersonOnly');
    }

    const dose = { device: 'fake_box', capability: 'dose' };
    const pattern = { points: [{ atMs: 0, value: 1 }, { atMs: 1_000, value: 5 }] };
    for (const answer of [
      await call('set_capability', { device: 'fake_box', capability: 'rearm' }),
      await call('set_capability', { ...dose, value: 5 }),
      await call('start_pattern', { ...dose, pattern }),
      await call('end_pattern', dose),
    ]) {
      expect(errorOf(answer)).toMatchObject({ code: 'person_only' });
    }
    expect(box.sent).toEqual([]);
    expect(await lines()).toContainEqual(expect.objectContaining({ kind: 'command', capability: 'rearm', outcome: 'refused', code: 'person_only', tokenId: id }));
  });

  it('are stopped, and stay so until a person says otherwise', async () => {
    const { assistant, box, send } = await setUp();
    const { call } = await assistant();
    const level = { device: 'fake_box', capability: 'level' };
    await call('set_capability', { ...level, value: 20 });
    expect((await call('get_stop_state')).structuredContent).toMatchObject({ active: false });
    expect((await call('stop_everything')).structuredContent).toMatchObject({ active: true });
    expect(box.sent.filter(({ capability }) => capability === 'level').at(-1)).toMatchObject({ value: 0 });
    expect((await call('stop_everything')).isError).toBe(false);
    const count = box.sent.length;
    expect(errorOf(await call('set_capability', { ...level, value: 5 }))).toMatchObject({ code: 'general_stop_active' });
    expect(errorOf(await call('start_pattern', { ...level, pattern: { points: [{ atMs: 0, value: 1 }, { atMs: 1_000, value: 5 }] } }))).toMatchObject({ code: 'general_stop_active' });
    expect(box.sent.slice(count).filter(({ value }) => value === 5)).toEqual([]);
    expect((await call('get_stop_state')).structuredContent).toMatchObject({ active: true });
    expect((await send('GET', '/safety')).body).toMatchObject({ active: true });
  });
});

describe('automations', () => {
  it('are started as they were read, followed and stopped', async () => {
    const { assistant, send, box } = await setUp();
    const { call } = await assistant({ permissions: ['devices.view', 'automations.start'] });
    await send('POST', '/automations', { name: 'Auto', text: 'actions: [{ set: fake_box.light, to: true }, { wait: 1h, note: Rest }, { set: fake_box.lock, to: true }]' });
    const [listed] = (await call('list_automations')).structuredContent!.automations as { revision: string }[];
    expect(listed).toMatchObject({ id: 'auto', name: 'Auto', running: false, startRefusal: null, confirm: [{ capability: 'lock' }] });
    expect(listed).not.toHaveProperty('text');

    expect(errorOf(await call('start_automation', { automation: 'auto', revision: 'old' }))).toMatchObject({ code: 'content_changed' });
    expect((await call('start_automation', { automation: 'auto', revision: listed!.revision })).structuredContent).toMatchObject({ run: { running: true, startedBy: 'user' } });
    await vi.waitFor(() => expect(box.sent).toEqual([{ capability: 'light', value: true }]));
    await vi.waitFor(async () =>
      expect((await call('get_automation', { automation: 'auto' })).structuredContent).toMatchObject({
        running: true,
        run: {
          result: null,
          branches: [{ branch: 1, now: { kind: 'wait', note: 'Rest', durationMs: 3_600_000 }, next: { kind: 'set', target: 'fake_box.lock', value: true } }],
        },
      }),
    );
    expect((await call('stop_automation', { automation: 'auto' })).structuredContent).toMatchObject({ run: { running: false, result: 'stopped', branches: [] } });
  });

  it('tell nothing of devices to a token that may not see them', async () => {
    const { assistant, send } = await setUp();
    await send('POST', '/automations', { name: 'Auto', text: 'actions: [{ wait: 1h }]' });
    const { revision } = (await send('GET', '/automations/auto')).body;
    const { call } = await assistant({ permissions: ['automations.start'] });
    expect((await call('start_automation', { automation: 'auto', revision })).structuredContent).toMatchObject({ automation: 'auto', run: null });
    expect(errorOf(await call('get_automation', { automation: 'auto' }))).toMatchObject({ code: 'forbidden' });
  });
});

describe('the log', () => {
  it('is read with its filters, page after page', async () => {
    const { assistant } = await setUp();
    const { call, id } = await assistant();
    await call('set_capability', { device: 'fake_box', capability: 'level', value: 5 });
    await call('set_capability', { device: 'fake_box', capability: 'light', value: true });
    const first = (await call('read_log', { token: id, limit: 1, kinds: ['command'] })).structuredContent!;
    expect(first.lines).toMatchObject([{ capability: 'light' }]);
    expect((await call('read_log', { token: id, before: first.next })).structuredContent!.lines).toMatchObject([{ capability: 'level' }]);
    expect((await call('read_log', { capability: 'level' })).structuredContent!.lines).toHaveLength(1);
    expect(errorOf(await call('read_log', { from: '2026-01-02T00:00:00Z', to: '2026-01-01T00:00:00Z' }))).toMatchObject({ code: 'invalid_range' });
  });
});

describe('the official client', () => {
  it.each([
    ['with a handshake', 'legacy'],
    ['without', { pin: STATELESS }],
    ['that finds out by itself', 'auto'],
  ] as const)('connects %s, lists the tools and calls one', async (_how, mode) => {
    const { server, createToken, box } = await setUp();
    const { secret } = await createToken({ permissions: DRIVE });
    await server.app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = server.app.server.address() as AddressInfo;
    const client = new Client({ name: 'test', version: '1.0.0' }, { versionNegotiation: { mode } });
    onTestFinished(() => client.close());
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/api/v1/mcp`), { requestInit: { headers: { Authorization: `Bearer ${secret}` } } }));
    expect(client.getServerVersion()).toMatchObject({ name: 'nexum-plus' });
    expect(client.getInstructions()).toContain('stop_everything');
    expect(names((await client.listTools()).tools)).toContain('set_capability');
    // It checks the answers against the schemas.
    const devices = await client.callTool({ name: 'list_devices', arguments: {} });
    expect(devices.structuredContent).toMatchObject({ devices: [{}, {}] });
    const done = await client.callTool({ name: 'set_capability', arguments: { device: 'fake_box', capability: 'level', value: 90 } });
    expect(done.structuredContent).toMatchObject({ requested: 90, applied: 80, limitedBy: 'device' });
    const refused = await client.callTool({ name: 'set_capability', arguments: { device: 'nothing', capability: 'level', value: 1 } });
    expect(refused.isError).toBe(true);
    expect(box.sent).toEqual([{ capability: 'level', value: 80 }]);
  });
});
