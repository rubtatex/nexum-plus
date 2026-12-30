import type { Identity, LoginRequest, OnboardingRequest, Permission, Restrictions, User } from '@nexumplus/core/api-types';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { ApiError, createApiClient, isSessionOver } from '../api/client.ts';

export type SessionStatus =
  | 'loading'
  /** The server did not answer. */
  | 'unreachable'
  /** No user exists yet. */
  | 'onboarding'
  | 'signed-out'
  | 'signed-in';

/** How far the clock of the browser may be behind the one of the server. */
const CLOCK_MARGIN_MS = 5_000;

const UNRESTRICTED: Restrictions = { devices: null, maxSensitivity: null, ceilings: [] };

/** Who is using this browser. Owns the API client, because losing the session shows up there. */
export const useSessionStore = defineStore('session', () => {
  const status = ref<SessionStatus>('loading');
  const user = ref<User>();
  const role = ref<Identity['role']>();
  const permissions = ref<ReadonlySet<Permission>>(new Set());
  const restrictions = ref(UNRESTRICTED);
  const expiresAt = ref<string | null>(null);
  /** The error code that says why the session ended, when nobody here asked for it. */
  const endedBy = ref<string>();

  const api = createApiClient({ onUnauthenticated: end });

  /** After signing in, and each time the server says that something changed. */
  function accept(identity: Identity): void {
    user.value = identity.user;
    role.value = identity.role;
    permissions.value = new Set(identity.permissions);
    restrictions.value = identity.restrictions;
    expiresAt.value = identity.expiresAt;
    endedBy.value = undefined;
    status.value = 'signed-in';
  }

  function end(code: string): void {
    // The server removes the sessions of an expired account, and then no longer knows whose this one was.
    const hasExpired = expiresAt.value !== null && Date.parse(expiresAt.value) <= Date.now() + CLOCK_MARGIN_MS;
    if (hasExpired) endedBy.value = 'account_expired';
    else if (status.value === 'signed-in' || code !== 'unauthenticated') endedBy.value = code;
    clear('signed-out');
  }

  function clear(next: SessionStatus): void {
    user.value = undefined;
    role.value = undefined;
    permissions.value = new Set();
    restrictions.value = UNRESTRICTED;
    expiresAt.value = null;
    status.value = next;
  }

  /** Asks the server again; never throws. */
  async function refresh(): Promise<void> {
    try {
      if ((await api.onboarding.status()).needed) clear('onboarding');
      else accept(await api.auth.me());
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (!isSessionOver(error)) clear('unreachable');
    }
  }

  async function signIn(credentials: LoginRequest): Promise<void> {
    accept(await api.auth.login(credentials));
  }

  async function completeOnboarding(administrator: OnboardingRequest): Promise<void> {
    accept(await api.onboarding.complete(administrator));
  }

  async function signOut(): Promise<void> {
    await api.auth.logout();
    endedBy.value = undefined;
    clear('signed-out');
  }

  const can = (permission: Permission): boolean => permissions.value.has(permission);

  return {
    status,
    user,
    role,
    permissions,
    restrictions,
    expiresAt,
    endedBy,
    api,
    can,
    accept,
    refresh,
    signIn,
    signOut,
    completeOnboarding,
  };
});
