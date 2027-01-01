import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pino } from 'pino';
import { onTestFinished } from 'vitest';
import type { InjectOptions } from 'fastify';
import { WebSocket } from 'ws';
import { hashPassword } from '../src/access/passwords.ts';
import { PERMISSIONS, SESSION_PERMISSIONS } from '../src/access/permissions.ts';
import { createServer, type ServerOptions } from '../src/server.ts';
import { openSqliteStorage } from '../src/storage/sqlite.ts';

export const PASSWORD = 'correct horse battery';
export const HOST = 'nexum.test:8642';
export const ORIGIN = `http://${HOST}`;

/** Real scrypt, at a cost that keeps the suite fast. */
export const cheapHash = (password: string) => hashPassword(password, { N: 1024, r: 8, p: 1 });

/** A server with an empty in-memory database, closed when the test ends. */
export async function startTestServer(options: Partial<ServerOptions> = {}) {
  const storage = openSqliteStorage(':memory:');
  const server = await createServer({
    storage,
    log: pino({ level: 'silent' }),
    interfacePath: 'does-not-exist',
    allowedHosts: ['nexum.test'],
    hashPassword: cheapHash,
    // Never made: nothing is installed unless the test gives a store.
    store: { path: join(tmpdir(), `nexum-none-${randomUUID()}`) },
    ...options,
  });
  onTestFinished(async () => {
    await server.app.close();
    storage.close();
  });
  return { ...server, storage };
}

/** Everything an API token can do for someone who holds everything. */
export const API_PERMISSIONS = PERMISSIONS.filter((permission) => !SESSION_PERMISSIONS.has(permission));

export type TestServer = Awaited<ReturnType<typeof startTestServer>>;

type Method = NonNullable<InjectOptions['method']>;

/** Sends requests the way the interface does: same origin, with the session cookie. */
export function browser({ app }: TestServer, cookie?: string) {
  return async (method: Method, path: string, body?: object, headers: Record<string, string> = {}) => {
    const response = await app.inject({
      method,
      url: `/api/v1${path}`,
      headers: { host: HOST, origin: ORIGIN, ...(cookie && { cookie }), ...headers },
      ...(body && { payload: body }),
    });
    return {
      status: response.statusCode,
      body: response.body ? response.json() : undefined,
      headers: response.headers,
      cookie: response.cookies.map(({ name, value }) => `${name}=${value}`)[0],
      cookies: response.cookies,
    };
  };
}

/** A client that holds an access token instead of a session. */
export function withToken({ app }: TestServer, token: string) {
  return async (method: Method, path: string, body?: object) => {
    const response = await app.inject({
      method,
      url: `/api/v1${path}`,
      headers: { host: HOST, authorization: `Bearer ${token}` },
      ...(body && { payload: body }),
    });
    return { status: response.statusCode, body: response.body ? response.json() : undefined };
  };
}

export async function onboard(server: TestServer): Promise<{ cookie: string; id: string }> {
  const response = await browser(server)('POST', '/onboarding', { username: 'boss', password: PASSWORD });
  return { cookie: response.cookie!, id: response.body.user.id };
}

/** Creates a user with the given role and signs in. */
export async function signInAs(server: TestServer, role: string, username = role) {
  const user = await server.accounts.createUser('system', { username, role, password: PASSWORD });
  const { secret } = server.accounts.openSession(user);
  return { cookie: `nexum_session=${secret}`, id: user.id };
}

export type Message = Record<string, unknown> & { type: string };

/** A client over a real connection, from the same origin unless `origin` says otherwise (null: none). */
export async function connect(
  server: TestServer,
  { origin, ...headers }: { cookie?: string; origin?: string | null; host?: string } = {},
) {
  const { port } = server.app.server.address() as AddressInfo;
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/v1/ws`, {
    headers: { ...headers, ...(origin !== null && { origin: origin ?? `http://127.0.0.1:${port}` }) },
  });
  const messages: Message[] = [];
  const servers: Message[] = [];
  let wake = () => {};
  socket.on('message', (data: Buffer) => {
    const message = JSON.parse(data.toString()) as Message;
    // Always the first one: `servers` keeps it out of the way of what a test waits for.
    if (message.type === 'server') servers.push(message);
    else messages.push(message);
    wake();
  });
  const closed = new Promise<number>((resolve) => socket.on('close', resolve));
  onTestFinished(() => socket.terminate());
  await new Promise((resolve, reject) => {
    socket.on('open', resolve);
    socket.on('error', reject);
  });
  return {
    socket,
    closed,
    messages,
    servers,
    send: (message: object) => socket.send(JSON.stringify(message)),
    /** Takes the next message, waiting for it if needed. */
    next: async (): Promise<Message> => {
      while (messages.length === 0) await new Promise<void>((resolve) => (wake = resolve));
      return messages.shift()!;
    },
  };
}
