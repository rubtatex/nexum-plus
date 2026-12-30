import { Value } from 'typebox/value';
import { PatternSchema } from '../api/device-schemas.ts';
import type { CommandResult, Identity, Pattern, PatternResult, Safety } from '../api/types.ts';
import type { RefusalDetail } from '../api/errors.ts';
import type { Scalar, TopicState } from '../state/topic-state.ts';

/** `id` is chosen by the client and returned in the matching result. */
export type MessageId = string | number;

export type ClientMessage =
  | { id?: MessageId; type: 'auth'; token: string }
  | { id?: MessageId; type: 'subscribe' | 'unsubscribe'; topic: string }
  /** Same rules as `POST /devices/:id/commands`. `value` is absent for an action. */
  | { id?: MessageId; type: 'command'; device: string; capability: string; value?: Scalar; durationMs?: number }
  /** Same rules as `POST /devices/:id/patterns`, then `DELETE`. */
  | { id?: MessageId; type: 'pattern'; device: string; capability: string; pattern: Pattern }
  | { id?: MessageId; type: 'end_pattern'; device: string; capability: string }
  /** The general stop, and its release. */
  | { id?: MessageId; type: 'stop' | 'release' }
  | { id?: MessageId; type: 'ping' };

export type ServerMessage =
  /**
   * `command` answers a command and `pattern` a pattern; `safety` answers a stop, once every device had its
   * time, or a release.
   */
  | {
      id?: MessageId;
      type: 'result';
      ok: true;
      command?: CommandResult;
      pattern?: PatternResult;
      safety?: Safety;
    }
  | { id?: MessageId; type: 'result'; ok: false; error: { code: string; message: string; refusal?: RefusalDetail } }
  | { type: 'snapshot'; topic: string; state: TopicState }
  | { type: 'patch'; topic: string; changes: TopicState; removed: string[] }
  /** What the caller may do has changed: what `GET /auth/me` now answers. Sent without being asked for. */
  | { type: 'identity'; identity: Identity }
  /**
   * The subscription is over: the subject of the topic is gone (a device was removed), or the caller no longer
   * has the permission it needs.
   */
  | { type: 'closed'; topic: string }
  /**
   * The first message to a client that is known, right after the answer to `auth` if it sent one. A page made for another version
   * than the one it hears of when it reconnects should load itself again.
   */
  | { type: 'server'; version: string };

/**
 * Close code for a connection that is not, or no longer, allowed. The client should check who it
 * is signed in as (`GET /auth/me`) and reconnect only if that succeeds.
 */
export const CLOSE_UNAUTHENTICATED = 4401;

/** Returns undefined for anything that is not a well-formed client message. */
export function parseClientMessage(text: string): ClientMessage | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const message = value as Record<string, unknown>;
  const { id, type, topic, token, device, capability, value: wanted, durationMs, pattern } = message;
  if (id !== undefined && typeof id !== 'string' && typeof id !== 'number') return undefined;
  const base = id === undefined ? {} : { id };

  switch (type) {
    case 'auth':
      return typeof token === 'string' ? { ...base, type, token } : undefined;
    case 'subscribe':
    case 'unsubscribe':
      return typeof topic === 'string' ? { ...base, type, topic } : undefined;
    case 'command':
      if (typeof device !== 'string' || typeof capability !== 'string') return undefined;
      if (wanted !== undefined && !isScalar(wanted)) return undefined;
      if (durationMs !== undefined && !(Number.isInteger(durationMs) && Number(durationMs) >= 0)) return undefined;
      return {
        ...base,
        type,
        device,
        capability,
        ...(wanted !== undefined && { value: wanted }),
        ...(durationMs !== undefined && { durationMs: Number(durationMs) }),
      };
    case 'pattern':
      if (typeof device !== 'string' || typeof capability !== 'string') return undefined;
      return Value.Check(PatternSchema, pattern) ? { ...base, type, device, capability, pattern } : undefined;
    case 'end_pattern':
      if (typeof device !== 'string' || typeof capability !== 'string') return undefined;
      return { ...base, type, device, capability };
    case 'stop':
    case 'release':
    case 'ping':
      return { ...base, type };
    default:
      return undefined;
  }
}

function isScalar(value: unknown): value is Scalar {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}
