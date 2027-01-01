import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from '../api/errors.ts';
import { requireSession, requireTokenKind, type Accounts, type Auth } from './accounts.ts';
import { requireConfigurable } from './command-rights.ts';
import type { KnownHosts } from './hosts.ts';
import { isPermission, SESSION_PERMISSIONS, type Permission, type TokenKind } from './permissions.ts';

/**
 * What a route requires, declared in its `config.access`:
 * - `'public'`: anyone who reaches the server;
 * - `'signed-in'`: any active user, for routes that only concern the caller's own account;
 * - a permission.
 */
export type RouteAccess = 'public' | 'signed-in' | Permission;

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: RouteAccess;
    /** Refused to an access token, whatever it carries. Always so with `SESSION_PERMISSIONS`. */
    session?: boolean;
    /**
     * Only for an access token of this kind: a session cookie is not looked at. No page calls such a route, so one from
     * elsewhere is refused even with a token. Every other route only takes API tokens.
     */
    token?: TokenKind;
  }
  interface FastifyRequest {
    /** Set on every route that is not public. Read it through `requireAuth`. */
    auth: Auth | null;
  }
}

export const SESSION_COOKIE = 'nexum_session';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function isRouteAccess(value: unknown): value is RouteAccess {
  return value === 'public' || value === 'signed-in' || (typeof value === 'string' && isPermission(value));
}

/**
 * Access control for the whole server. Must be installed before any route: registering a route that
 * does not declare its access throws, so the server cannot start with a forgotten one. A request
 * addressed to a name the server does not have is refused before anything else.
 * Returns what each route declared, keyed by method and address.
 */
export function installAccessControl(
  app: FastifyInstance,
  accounts: Accounts,
  hosts: KnownHosts,
): ReadonlyMap<string, RouteAccess> {
  const declared = new Map<string, RouteAccess>();
  app.decorateRequest('auth', null);

  // First, and for every address including unknown ones: the Origin check below compares with Host,
  // so it only means something once Host is a name this server really has.
  app.addHook('onRequest', async (request) => {
    const name = hosts.nameOf(request.headers.host);
    if (name === undefined) {
      throw new ApiError(400, 'invalid_host', 'The Host header is missing or malformed');
    }
    if (!hosts.accepts(name)) {
      throw new ApiError(
        403,
        'unknown_host',
        `This server is not known as "${name}". Use its IP address, or add this name to NEXUM_ALLOWED_HOSTS.`,
      );
    }
  });

  app.addHook('onRoute', (route) => {
    const access = route.config?.access;
    if (!isRouteAccess(access)) {
      throw new Error(`Route ${String(route.method)} ${route.url} does not declare its access`);
    }
    if (access === 'devices.configure' && !/\/devices\/:id(\/|$)/.test(route.url)) {
      throw new Error(`Route ${String(route.method)} ${route.url} must name the device it configures`);
    }
    for (const method of [route.method].flat()) declared.set(`${method} ${route.url}`, access);
  });

  app.addHook('onRequest', async (request) => {
    if (request.is404) return;
    const { access, token } = request.routeOptions.config;
    const isTokenOnly = token !== undefined;
    if (!access) throw new Error('Route without access declaration');

    const changesState = !SAFE_METHODS.has(request.method);
    const bearer = readBearer(request);
    // Browsers attach cookies by themselves, so a request that relies on one must prove which page
    // sent it. A bearer token is only ever sent on purpose.
    if (isTokenOnly || (changesState && bearer === undefined)) {
      const origin = checkOrigin(request);
      const reliesOnCookie = !isTokenOnly && access !== 'public' && request.cookies[SESSION_COOKIE] !== undefined;
      if (origin === 'foreign' || (origin === 'absent' && reliesOnCookie)) {
        throw new ApiError(403, 'bad_origin', 'The Origin header does not match this server');
      }
    }
    if (access === 'public') return;

    const fromCookie = () => (isTokenOnly ? undefined : authenticateCookie(request, accounts));
    const auth = bearer === undefined ? fromCookie() : accounts.authenticateToken(bearer);
    if (!auth) throw new ApiError(401, 'unauthenticated', 'Sign in or provide a valid access token');
    // First, so that a refusal can be told with who was refused.
    request.auth = auth;
    requireAccess(request, auth);
  });

  // A body may take its time to arrive: what was true of the headers may no longer be.
  app.addHook('preHandler', async (request) => {
    if (!request.auth || request.body === undefined) return;
    const auth = accounts.renew(request.auth);
    requireAccess(request, auth);
    request.auth = auth;
  });
  return declared;
}

function requireAccess(request: FastifyRequest, auth: Auth): void {
  const { access, session, token = 'api' } = request.routeOptions.config;
  requireTokenKind(auth, token);
  if (session || SESSION_PERMISSIONS.has(access as Permission)) requireSession(auth);
  if (access === 'public' || access === 'signed-in' || access === undefined) return;
  if (!auth.permissions.has(access)) throw new ApiError(403, 'forbidden', `Needs the permission ${access}`);
  // Every route with this permission is about one device: see the check made when it is registered.
  if (access === 'devices.configure') requireConfigurable(auth, [(request.params as { id: string }).id]);
}

export function requireAuth(request: FastifyRequest): Auth {
  if (!request.auth) throw new Error('Route is public: it has no authenticated user');
  return request.auth;
}

export function authenticateCookie(request: FastifyRequest, accounts: Accounts): Auth | undefined {
  const secret = request.cookies[SESSION_COOKIE];
  return secret ? accounts.authenticateSession(secret) : undefined;
}

/** Compares the page that sent the request with the address the server was reached at. */
export function checkOrigin(request: FastifyRequest): 'same' | 'foreign' | 'absent' {
  const { origin, host } = request.headers;
  if (origin === undefined) return 'absent';
  const originHost = URL.parse(origin)?.host;
  return originHost && originHost === host?.toLowerCase() ? 'same' : 'foreign';
}

/** Undefined when the header is absent; a malformed one never falls back to the cookie. */
function readBearer(request: FastifyRequest): string | undefined {
  const { authorization } = request.headers;
  if (authorization === undefined) return undefined;
  return /^Bearer +(\S+)$/i.exec(authorization)?.[1] ?? '';
}
