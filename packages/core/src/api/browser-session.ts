import type { CookieSerializeOptions } from '@fastify/cookie';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { SESSION_LIFETIME_MS, type Auth } from '../access/accounts.ts';
import { SESSION_COOKIE } from '../access/guard.ts';
import { toIdentity } from './serialize.ts';
import type { Identity } from './types.ts';

function cookieOptions(request: FastifyRequest): CookieSerializeOptions {
  // A Secure cookie would be dropped over plain HTTP, which is how a local network is reached.
  return { path: '/', httpOnly: true, sameSite: 'strict', secure: request.protocol === 'https' };
}

export function startBrowserSession(
  request: FastifyRequest,
  reply: FastifyReply,
  session: { secret: string; auth: Auth },
): Identity {
  reply.setCookie(SESSION_COOKIE, session.secret, {
    ...cookieOptions(request),
    maxAge: SESSION_LIFETIME_MS / 1000,
  });
  return toIdentity(session.auth);
}

export function endBrowserSession(request: FastifyRequest, reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, cookieOptions(request));
}
