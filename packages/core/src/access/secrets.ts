import { createHash, randomBytes } from 'node:crypto';

/** Opaque 256-bit secret. The prefix only helps people and secret scanners recognise it. */
export function generateSecret(prefix: 'nxs' | 'nxt' | 'nxa'): string {
  return `${prefix}_${randomBytes(32).toString('base64url')}`;
}

/**
 * Secrets are stored and looked up by hash. A fast hash is enough because they are random, and
 * looking up by hash means the secret itself is never compared, so timing reveals nothing usable.
 */
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('base64url');
}
