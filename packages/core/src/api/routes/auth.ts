import type { FastifyReply } from 'fastify';
import { Type } from 'typebox';
import { requireAuth } from '../../access/guard.ts';
import { RateLimiter } from '../../access/rate-limiter.ts';
import { endBrowserSession, startBrowserSession } from '../browser-session.ts';
import type { ApiContext, App } from '../context.ts';
import { ApiError } from '../errors.ts';
import {
  AccessTokenSchema,
  ChangePasswordBody,
  CreateAccessTokenBody,
  CreatedAccessTokenSchema,
  ErrorSchema,
  IdentitySchema,
  IdParams,
  LoginBody,
  UpdateAccessTokenBody,
} from '../schemas.ts';
import { toAccessToken, toGrant, toIdentity } from '../serialize.ts';

const ATTEMPT_WINDOW_MS = 5 * 60_000;

export function registerAuthRoutes(app: App, { accounts }: ApiContext): void {
  // Per account and address, so that nobody can lock someone else out; and per address, so that
  // trying many accounts does not help.
  const accountAttempts = new RateLimiter({ limit: 5, windowMs: ATTEMPT_WINDOW_MS });
  const addressAttempts = new RateLimiter({ limit: 30, windowMs: ATTEMPT_WINDOW_MS });

  function countAttempt(reply: FastifyReply, limiter: RateLimiter, key: string): void {
    const waitMs = limiter.consume(key);
    if (waitMs === 0) return;
    reply.header('retry-after', Math.ceil(waitMs / 1000));
    throw new ApiError(429, 'too_many_attempts', 'Too many attempts, try again later');
  }

  app.post(
    '/auth/login',
    {
      config: { access: 'public' },
      schema: {
        tags: ['auth'],
        summary: 'Sign in; the session is returned as a cookie',
        body: LoginBody,
        response: { 200: IdentitySchema, '4xx': ErrorSchema },
      },
    },
    async (request, reply) => {
      const { username, password } = request.body;
      // Counted before the password is verified: parallel attempts must not slip through.
      const accountKey = `${request.ip} ${username.toLowerCase()}`;
      countAttempt(reply, addressAttempts, request.ip);
      countAttempt(reply, accountAttempts, accountKey);
      const session = await accounts.login(username, password);
      accountAttempts.reset(accountKey);
      return startBrowserSession(request, reply, session);
    },
  );

  app.post(
    '/auth/logout',
    {
      config: { access: 'signed-in' },
      schema: {
        tags: ['auth'],
        summary: 'End the session, or revoke the access token used for this request',
        response: { 204: Type.Null(), '4xx': ErrorSchema },
      },
    },
    (request, reply) => {
      accounts.revoke(requireAuth(request));
      endBrowserSession(request, reply);
      reply.code(204).send(null);
    },
  );

  app.get(
    '/auth/me',
    {
      config: { access: 'signed-in' },
      schema: {
        tags: ['auth'],
        summary: 'Get the current user, and what this session or access token may do',
        response: { 200: IdentitySchema, '4xx': ErrorSchema },
      },
    },
    (request) => toIdentity(requireAuth(request)),
  );

  app.put(
    '/auth/password',
    {
      config: { access: 'signed-in', session: true },
      schema: {
        tags: ['auth'],
        summary: 'Change your own password; your other sessions are ended',
        body: ChangePasswordBody,
        response: { 204: Type.Null(), '4xx': ErrorSchema },
      },
    },
    async (request, reply) => {
      const auth = requireAuth(request);
      const key = `password ${auth.user.id}`;
      countAttempt(reply, accountAttempts, key);
      await accounts.changeOwnPassword(auth, request.body.currentPassword, request.body.newPassword);
      accountAttempts.reset(key);
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/auth/tokens',
    {
      config: { access: 'signed-in' },
      schema: {
        tags: ['auth'],
        summary: 'List your access tokens',
        response: { 200: Type.Array(AccessTokenSchema), '4xx': ErrorSchema },
      },
    },
    (request) => {
      const { user } = requireAuth(request);
      return accounts.listAccessTokens(user.id).map((token) => toAccessToken(token, user, accounts));
    },
  );

  app.post(
    '/auth/tokens',
    {
      config: { access: 'signed-in', session: true },
      schema: {
        tags: ['auth'],
        summary: 'Create an access token, with your own rights or less',
        description:
          'An `api` token is for this API and the WebSocket (`mcp_token_only` for the other kind), an `mcp` token for `/mcp` ' +
          '(`api_token_not_for_mcp`). At least one permission has to be given, and an MCP token only holds what the MCP tools ' +
          'use (`permission_not_for_mcp`). Restrictions and expiry are your own when absent. Refused with `exceeds_own_rights` ' +
          'beyond what you hold. If you hold less later, so does the token. It never manages accounts, even with `users.manage`.',
        body: CreateAccessTokenBody,
        response: { 201: CreatedAccessTokenSchema, '4xx': ErrorSchema },
      },
    },
    (request, reply) => {
      const auth = requireAuth(request);
      const { kind, name, permissions } = request.body;
      const { secret, record } = accounts.createAccessToken(auth, { kind, name, permissions, ...toGrant(request.body) });
      reply.code(201);
      return { token: secret, accessToken: toAccessToken(record, auth.user, accounts) };
    },
  );

  app.patch(
    '/auth/tokens/:id',
    {
      config: { access: 'signed-in', session: true },
      schema: {
        tags: ['auth'],
        summary: 'Change one of your access tokens',
        description:
          'Within what you hold at the moment (`exceeds_own_rights`). Applies at once, open connections included.',
        params: IdParams,
        body: UpdateAccessTokenBody,
        response: { 200: AccessTokenSchema, '4xx': ErrorSchema },
      },
    },
    (request) => {
      const auth = requireAuth(request);
      const { name, permissions } = request.body;
      const changes = { name, permissions, ...toGrant(request.body) };
      return toAccessToken(accounts.updateAccessToken(auth, request.params.id, changes), auth.user, accounts);
    },
  );

  app.delete(
    '/auth/tokens/:id',
    {
      config: { access: 'signed-in', session: true },
      schema: {
        tags: ['auth'],
        summary: 'Revoke one of your access tokens',
        params: IdParams,
        response: { 204: Type.Null(), '4xx': ErrorSchema },
      },
    },
    (request, reply) => {
      accounts.revokeAccessToken(requireAuth(request), request.params.id);
      reply.code(204).send(null);
    },
  );
}
