import { randomUUID } from 'node:crypto';
import type { Sensitivity } from '@nexumplus/sdk';
import { ApiError } from '../api/errors.ts';
import { requireOwnCeiling } from '../devices/stored.ts';
import type { AccessTokenRecord, OwnCeiling, Restrictions, Storage, UserRecord } from '../storage/storage.ts';
import { hashPassword, verifyPassword } from './passwords.ts';
import { isPermission, MCP_PERMISSIONS, PERMISSIONS, SESSION_PERMISSIONS, type Permission, type TokenKind } from './permissions.ts';
import type { CeilingSource } from './refusals.ts';
import { intersect, isWithin, lowestCeilings, UNRESTRICTED, type Rights } from './restrictions.ts';
import { generateSecret, hashSecret } from './secrets.ts';

const HOUR = 3_600_000;
export const SESSION_LIFETIME_MS = 30 * 24 * HOUR;
/** "Last used" is only written this often, to spare the SD card. */
const SESSION_TOUCH_MS = HOUR;
const TOKEN_TOUCH_MS = 5 * 60_000;
const MAX_TOKENS_PER_USER = 100;
/** A Raspberry Pi has no clock of its own: the time may jump once it is known. */
const EXPIRY_CHECK_MS = 60_000;

export interface Role {
  id: string;
  name: string;
  permissions: ReadonlySet<Permission>;
  provided: boolean;
}

export interface Credential {
  /** `account`: nobody is there, something acts for the account whose id it is. It opens no route. */
  kind: 'session' | 'token' | 'account';
  id: string;
}

/**
 * Who is making a request, how they proved it, and what they may do at this moment. Anything that lasts
 * must call `Accounts.renew` again rather than keep relying on it.
 */
export interface Auth extends Rights {
  user: UserRecord;
  role: { id: string; name: string };
  credential: Credential;
  /** The name of the access token used, if any. */
  tokenName: string | null;
  /** What that token is for. */
  tokenKind: TokenKind | null;
  /** What `restrictions` comes from, to tell which one lowered a value. */
  grants: readonly { source: Exclude<CeilingSource, 'device'>; restrictions: Restrictions }[];
}

/** Who changes accounts and roles. `system` is the server itself, which is not bound by what a user holds. */
export type Actor = Auth | 'system';

export interface NewUser {
  username: string;
  displayName?: string | undefined;
  password: string;
}

/** What is absent stays as it is; on creation, it is what whoever creates holds. */
export interface RestrictionChanges {
  devices?: string[] | null | undefined;
  maxSensitivity?: Sensitivity | null | undefined;
  /** Whether each is dormant is for the server to tell: what is given is not looked at. */
  ceilings?: Omit<OwnCeiling, 'dormant'>[] | undefined;
}

interface GrantChanges {
  restrictions?: RestrictionChanges | undefined;
  expiresAt?: number | null | undefined;
}

export interface UserChanges extends GrantChanges {
  displayName?: string | undefined;
  role?: string | undefined;
  disabled?: boolean | undefined;
  password?: string | undefined;
}

export interface TokenChanges extends GrantChanges {
  name?: string | undefined;
  permissions?: Permission[] | undefined;
}

export interface NewToken extends GrantChanges {
  kind: TokenKind;
  name: string;
  permissions: Permission[];
}

export interface AccountsOptions {
  storage: Storage;
  /** Replaced in tests by a cheaper cost. */
  hash?: (password: string) => Promise<string>;
}

export class Accounts {
  readonly #storage: Storage;
  readonly #hash: (password: string) => Promise<string>;
  readonly #listeners = new Set<(userId: string) => void>();
  readonly #roleListeners = new Set<() => void>();
  /** Read again after each change. */
  #roles: ReadonlyMap<string, Role> | undefined;
  #decoyHash: Promise<string> | undefined;
  #expiryTimer: NodeJS.Timeout | undefined;
  /** What expired until then has been dealt with. */
  #expiredUntil = 0;
  #isClosed = false;

  constructor({ storage, hash = hashPassword }: AccountsOptions) {
    this.#storage = storage;
    this.#hash = hash;
    storage.sessions.deleteExpired(Date.now());
    this.#endExpired();
  }

  /** Stops watching for what expires. The storage may then be closed. */
  close(): void {
    this.#isClosed = true;
    clearTimeout(this.#expiryTimer);
  }

  /**
   * Called when what a user or one of their tokens may do may have changed, their end included. Whatever
   * relies on an earlier `Auth` of this user must renew it.
   */
  onAccessChange(listener: (userId: string) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Called when a role is deleted. Nobody has it by then, but other things may name it. */
  onRoleDeleted(listener: () => void): void {
    this.#roleListeners.add(listener);
  }

  // --- Onboarding and sign-in

  needsOnboarding(): boolean {
    return this.#storage.users.count() === 0;
  }

  async onboard(input: NewUser): Promise<UserRecord> {
    const refuseIfDone = () => {
      if (!this.needsOnboarding()) {
        throw new ApiError(409, 'already_onboarded', 'The first administrator already exists');
      }
    };
    refuseIfDone();
    const user = this.#newUser(input, 'admin', await this.#hash(input.password));
    this.#storage.transaction(() => {
      // Checked again: another request may have finished while the password was hashed.
      refuseIfDone();
      this.#storage.users.insert(user);
    });
    return user;
  }

  /** Verifies the password, then opens a session. */
  async login(username: string, password: string): Promise<{ secret: string; auth: Auth }> {
    const candidate = this.#storage.users.findByUsername(username);
    // An unknown user costs the same time as a wrong password.
    const matches = await verifyPassword(password, candidate?.passwordHash ?? (await this.#decoy()));
    // Read again: the account may have changed while the password was verified.
    const user = candidate && this.#storage.users.get(candidate.id);
    if (!matches || !user || user.passwordHash !== candidate.passwordHash) {
      throw new ApiError(401, 'invalid_credentials', 'Wrong username or password');
    }
    if (user.disabled) {
      throw new ApiError(403, 'account_disabled', 'This account is disabled');
    }
    if (isPast(user.expiresAt)) throw expired(403, 'account');
    return this.openSession(user);
  }

  openSession(user: UserRecord): { secret: string; auth: Auth } {
    const now = Date.now();
    const secret = generateSecret('nxs');
    const id = randomUUID();
    this.#storage.sessions.deleteExpired(now);
    this.#storage.sessions.insert({
      id,
      userId: user.id,
      tokenHash: hashSecret(secret),
      createdAt: now,
      lastUsedAt: now,
      expiresAt: now + SESSION_LIFETIME_MS,
    });
    return { secret, auth: this.#toAuth(user, { kind: 'session', id }) };
  }

  /** Ends the credential itself: signs a session out, or revokes the access token used. */
  revoke(auth: Auth): void {
    if (auth.credential.kind === 'session') this.#storage.sessions.delete(auth.credential.id);
    else this.#storage.accessTokens.delete(auth.credential.id);
    this.#publish(auth.user.id);
  }

  // --- Authentication of requests

  /** Undefined when the secret means nothing. Throws when it does, but for something that expired. */
  authenticateSession(secret: string): Auth | undefined {
    const now = Date.now();
    const session = this.#storage.sessions.findByTokenHash(hashSecret(secret));
    if (!session || session.expiresAt <= now) return undefined;
    const auth = this.#authFor(session.userId, { kind: 'session', id: session.id });
    if (auth && now - session.lastUsedAt >= SESSION_TOUCH_MS) {
      this.#storage.sessions.touch(session.id, now, now + SESSION_LIFETIME_MS);
    }
    return auth;
  }

  /** Same. */
  authenticateToken(secret: string): Auth | undefined {
    const now = Date.now();
    const token = this.#storage.accessTokens.findByTokenHash(hashSecret(secret));
    if (!token) return undefined;
    const auth = this.#authFor(token.userId, { kind: 'token', id: token.id }, token);
    if (auth && now - (token.lastUsedAt ?? 0) >= TOKEN_TOUCH_MS) {
      this.#storage.accessTokens.touch(token.id, now);
    }
    return auth;
  }

  /** What an access obtained earlier has become. Throws a 401 when nothing is left of it. */
  renew({ credential, user }: Auth): Auth {
    let auth: Auth | undefined;
    if (credential.kind === 'session') {
      const session = this.#storage.sessions.get(credential.id);
      if (session && session.expiresAt > Date.now()) auth = this.#authFor(user.id, credential);
    } else if (credential.kind === 'account') {
      auth = this.#authFor(credential.id, credential);
    } else {
      const token = this.#storage.accessTokens.get(credential.id);
      if (token) auth = this.#authFor(user.id, credential, token);
    }
    if (!auth) throw new ApiError(401, 'unauthenticated', 'Sign in or provide a valid access token');
    return auth;
  }

  /**
   * What an account, or one of its tokens, may do right now, for something that acts for it while nobody is
   * there. Throws a 401 when it is gone, disabled or expired: a token that is gone never gives way to its account.
   */
  actFor({ userId, tokenId }: { userId: string; tokenId: string | null }): Auth {
    let auth: Auth | undefined;
    if (tokenId === null) auth = this.#authFor(userId, { kind: 'account', id: userId });
    else {
      const token = this.#storage.accessTokens.get(tokenId);
      if (token?.userId === userId) auth = this.#authFor(userId, { kind: 'token', id: tokenId }, token);
    }
    if (!auth) throw new ApiError(401, 'unauthenticated', 'This account or access token is gone or disabled');
    return auth;
  }

  /** Same, or undefined when nothing is left of it. */
  tryRenew(auth: Auth): Auth | undefined {
    try {
      return this.renew(auth);
    } catch (error) {
      if (error instanceof ApiError) return undefined;
      throw error;
    }
  }

  #authFor(userId: string, credential: Credential, token?: AccessTokenRecord): Auth | undefined {
    const user = this.#storage.users.get(userId);
    if (!user || user.disabled) return undefined;
    if (isPast(user.expiresAt)) throw expired(401, 'account');
    if (token && isPast(token.expiresAt)) throw expired(401, 'token');
    return this.#toAuth(user, credential, token);
  }

  #toAuth(user: UserRecord, credential: Credential, token?: AccessTokenRecord): Auth {
    const { id, name } = this.#requireRole(user.roleId);
    const rights = token ? this.rightsOfToken(token, user) : this.rightsOf(user);
    return {
      user,
      role: { id, name },
      credential,
      tokenName: token?.name ?? null,
      tokenKind: token?.kind ?? null,
      ...rights,
      grants: [
        { source: 'account', restrictions: user.restrictions },
        ...(token ? [{ source: 'token' as const, restrictions: token.restrictions }] : []),
      ],
    };
  }

  rightsOf({ roleId, restrictions, expiresAt }: UserRecord): Rights {
    return { permissions: this.#requireRole(roleId).permissions, restrictions, expiresAt };
  }

  /**
   * What a token gives right now: never more than what its owner holds, never `SESSION_PERMISSIONS`, and for an MCP
   * token never more than `MCP_PERMISSIONS`, whatever is stored.
   */
  rightsOfToken(token: AccessTokenRecord, owner: UserRecord): Rights {
    const held = this.rightsOf(owner);
    const permissions = new Set(
      token.permissions
        .filter(isPermission)
        .filter((permission) => !SESSION_PERMISSIONS.has(permission) && (token.kind === 'api' || MCP_PERMISSIONS.has(permission))),
    );
    return intersect({ ...token, permissions }, held);
  }

  // --- Own account

  async changeOwnPassword(auth: Auth, currentPassword: string, newPassword: string): Promise<void> {
    requireSession(auth);
    if (!(await verifyPassword(currentPassword, auth.user.passwordHash))) {
      throw new ApiError(403, 'wrong_password', 'The current password is wrong');
    }
    const passwordHash = await this.#hash(newPassword);
    this.#storage.transaction(() => {
      this.#storage.users.update({ ...this.renew(auth).user, passwordHash });
      this.#storage.sessions.deleteForUser(auth.user.id, auth.credential.id);
    });
    this.#publish(auth.user.id);
  }

  listAccessTokens(userId: string): AccessTokenRecord[] {
    this.#requireUser(userId);
    return this.#storage.accessTokens.listForUser(userId);
  }

  /** Restrictions and expiry that are not given are those of the owner at this moment. */
  createAccessToken(
    given: Auth,
    { kind, name, permissions, restrictions, expiresAt }: NewToken,
  ): { secret: string; record: AccessTokenRecord } {
    requireSession(given);
    requireTokenPermissions(kind, permissions);
    const secret = generateSecret('nxt');
    const record = this.#storage.transaction(() => {
      const owner = this.renew(given);
      if (this.#storage.accessTokens.listForUser(owner.user.id).length >= MAX_TOKENS_PER_USER) {
        throw new ApiError(409, 'too_many_tokens', `A user can have at most ${MAX_TOKENS_PER_USER} access tokens`);
      }
      const record: AccessTokenRecord = {
        id: randomUUID(),
        userId: owner.user.id,
        kind,
        name,
        tokenHash: hashSecret(secret),
        createdAt: Date.now(),
        lastUsedAt: null,
        permissions,
        restrictions: this.#applyRestrictions(owner.restrictions, restrictions, owner.restrictions),
        expiresAt: applyExpiry(owner.expiresAt, expiresAt),
      };
      requireWithin(this.#toRights(record), owner);
      this.#storage.accessTokens.insert(record);
      return record;
    });
    this.#scheduleExpiry();
    return { secret, record };
  }

  updateAccessToken(given: Auth, tokenId: string, changes: TokenChanges): AccessTokenRecord {
    requireSession(given);
    const after = this.#storage.transaction(() => {
      const owner = this.renew(given);
      const before = this.#requireToken(owner.user.id, tokenId);
      if (changes.permissions) requireTokenPermissions(before.kind, changes.permissions);
      const after: AccessTokenRecord = {
        ...before,
        name: changes.name ?? before.name,
        permissions: changes.permissions ?? before.permissions,
        restrictions: this.#applyRestrictions(before.restrictions, changes.restrictions, owner.restrictions),
        expiresAt: applyExpiry(before.expiresAt, changes.expiresAt),
      };
      // Only what is asked for: what the token already had may exceed an owner who holds less since then,
      // and counts for nothing beyond them.
      const { devices, maxSensitivity, ceilings } = changes.restrictions ?? {};
      requireWithin(
        {
          permissions: new Set(changes.permissions ?? []),
          restrictions: {
            devices: devices === undefined ? owner.restrictions.devices : after.restrictions.devices,
            maxSensitivity: maxSensitivity === undefined ? owner.restrictions.maxSensitivity : maxSensitivity,
            ceilings: ceilings === undefined ? owner.restrictions.ceilings : after.restrictions.ceilings,
          },
          expiresAt: changes.expiresAt === undefined ? owner.expiresAt : after.expiresAt,
        },
        owner,
      );
      this.#storage.accessTokens.update(after);
      return after;
    });
    this.#scheduleExpiry();
    this.#publish(after.userId);
    return after;
  }

  revokeAccessToken(auth: Auth, tokenId: string): void {
    requireSession(auth);
    this.#requireToken(auth.user.id, tokenId);
    this.#storage.accessTokens.delete(tokenId);
    this.#publish(auth.user.id);
  }

  // --- User management

  listUsers(): UserRecord[] {
    return this.#storage.users.list();
  }

  getUser(id: string): UserRecord {
    return this.#requireUser(id);
  }

  /** Whether `actor` may change this account, or this role: only when it holds no more than they do. */
  mayManage(actor: Auth, target: UserRecord | Role): boolean {
    if (!('roleId' in target)) return isRoleWithin(target.permissions, actor);
    return isWithin(this.rightsOf(target), actor);
  }

  async createUser(given: Actor, input: NewUser & GrantChanges & { role: string }): Promise<UserRecord> {
    this.#requireManager(given);
    this.#requireGivenRole(input.role);
    const passwordHash = await this.#hash(input.password);
    const user = this.#storage.transaction(() => {
      const actor = this.#requireManager(given);
      this.#requireGivenRole(input.role);
      const user: UserRecord = {
        ...this.#newUser(input, input.role, passwordHash),
        restrictions: this.#applyRestrictions(actor.restrictions, input.restrictions, actor.restrictions),
        expiresAt: applyExpiry(actor.expiresAt, input.expiresAt),
      };
      requireWithin(this.rightsOf(user), actor);
      if (this.#storage.users.findByUsername(user.username)) {
        throw new ApiError(409, 'username_taken', 'This username is already used');
      }
      this.#storage.users.insert(user);
      return user;
    });
    this.#scheduleExpiry();
    return user;
  }

  async updateUser(given: Actor, id: string, changes: UserChanges): Promise<UserRecord> {
    const requireAllowed = () => {
      const actor = this.#requireManager(given);
      const before = this.#requireUser(id);
      // Otherwise setting a password would be a way to become someone who holds more.
      requireWithin(this.rightsOf(before), actor);
      if (changes.role !== undefined) this.#requireGivenRole(changes.role);
      return { actor, before };
    };
    requireAllowed();
    const passwordHash = changes.password === undefined ? undefined : await this.#hash(changes.password);

    const after = this.#storage.transaction(() => {
      const { actor, before } = requireAllowed();
      const after: UserRecord = {
        ...before,
        displayName: changes.displayName ?? before.displayName,
        roleId: changes.role ?? before.roleId,
        disabled: changes.disabled ?? before.disabled,
        passwordHash: passwordHash ?? before.passwordHash,
        restrictions: this.#applyRestrictions(before.restrictions, changes.restrictions, actor.restrictions),
        expiresAt: applyExpiry(before.expiresAt, changes.expiresAt),
      };
      requireWithin(this.rightsOf(after), actor);
      this.#keepingManagers(() => this.#storage.users.update(after));
      if (passwordHash !== undefined || (after.disabled && !before.disabled)) {
        this.#storage.sessions.deleteForUser(id);
      }
      // A password set by someone else means the account may be compromised: start clean.
      if (passwordHash !== undefined) this.#storage.accessTokens.deleteForUser(id);
      return after;
    });
    this.#scheduleExpiry();
    this.#publish(id);
    return after;
  }

  deleteUser(given: Actor, id: string): void {
    this.#storage.transaction(() => {
      const actor = this.#requireManager(given);
      requireWithin(this.rightsOf(this.#requireUser(id)), actor);
      this.#keepingManagers(() => this.#storage.users.delete(id));
    });
    this.#publish(id);
  }

  revokeTokenOf(given: Actor, userId: string, tokenId: string): void {
    const actor = this.#requireManager(given);
    requireWithin(this.rightsOf(this.#requireUser(userId)), actor);
    this.#requireToken(userId, tokenId);
    this.#storage.accessTokens.delete(tokenId);
    this.#publish(userId);
  }

  // --- Roles

  listRoles(): Role[] {
    return [...this.#readRoles().values()];
  }

  countUsersOf(roleId: string): number {
    return this.listUsers().filter((user) => user.roleId === roleId).length;
  }

  createRole(given: Actor, { name, permissions }: { name: string; permissions: Permission[] }): Role {
    const role: Role = { id: randomUUID(), name: name.trim(), permissions: new Set(permissions), provided: false };
    this.#changeRoles(() => {
      requireRoleWithin(role.permissions, this.#requireManager(given));
      this.#requireFreeName(role);
      this.#storage.roles.insert({ ...role, permissions: [...role.permissions] });
    });
    return role;
  }

  updateRole(
    given: Actor,
    id: string,
    changes: { name?: string | undefined; permissions?: Permission[] | undefined },
  ): Role {
    const after = this.#changeRoles(() => {
      const actor = this.#requireManager(given);
      const before = this.#requireCustomRole(id);
      const after: Role = {
        ...before,
        name: changes.name?.trim() ?? before.name,
        permissions: new Set(changes.permissions ?? before.permissions),
      };
      // Neither add what they lack, nor take it away from those who hold it.
      requireRoleWithin(before.permissions, actor);
      requireRoleWithin(after.permissions, actor);
      this.#requireFreeName(after);
      this.#keepingManagers(() => {
        this.#storage.roles.update({ ...after, permissions: [...after.permissions] });
        this.#roles = undefined;
      });
      return after;
    });
    for (const user of this.listUsers()) if (user.roleId === id) this.#publish(user.id);
    return after;
  }

  deleteRole(given: Actor, id: string): void {
    this.#changeRoles(() => {
      const actor = this.#requireManager(given);
      requireRoleWithin(this.#requireCustomRole(id).permissions, actor);
      if (this.countUsersOf(id) > 0) throw new ApiError(409, 'role_in_use', 'Accounts still have this role');
      this.#storage.roles.delete(id);
    });
    for (const listener of this.#roleListeners) listener();
  }

  #changeRoles<T>(work: () => T): T {
    try {
      return this.#storage.transaction(work);
    } finally {
      // Whether it was done or undone.
      this.#roles = undefined;
    }
  }

  #readRoles(): ReadonlyMap<string, Role> {
    return (this.#roles ??= new Map(
      this.#storage.roles
        .list()
        .map((role) => [role.id, { ...role, permissions: new Set(role.permissions.filter(isPermission)) }]),
    ));
  }

  #requireRole(id: string): Role {
    const role = this.#readRoles().get(id);
    if (!role) throw new ApiError(404, 'role_not_found', 'No such role');
    return role;
  }

  #requireGivenRole(id: string): void {
    if (!this.#readRoles().has(id)) throw new ApiError(400, 'unknown_role', 'No such role');
  }

  #requireCustomRole(id: string): Role {
    const role = this.#requireRole(id);
    if (role.provided) throw new ApiError(409, 'provided_role', 'A provided role cannot be changed: copy it');
    return role;
  }

  #requireFreeName({ id, name }: Role): void {
    const isSame = (role: Role) => role.id !== id && role.name.toLowerCase() === name.toLowerCase();
    if (this.listRoles().some(isSame)) throw new ApiError(409, 'role_name_taken', 'Another role has this name');
  }

  // ---

  #newUser(input: NewUser, roleId: string, passwordHash: string): UserRecord {
    return {
      id: randomUUID(),
      username: input.username,
      displayName: input.displayName ?? input.username,
      roleId,
      passwordHash,
      disabled: false,
      createdAt: Date.now(),
      restrictions: UNRESTRICTED,
      expiresAt: null,
    };
  }

  #requireUser(id: string): UserRecord {
    const user = this.#storage.users.get(id);
    if (!user) throw new ApiError(404, 'user_not_found', 'No such user');
    return user;
  }

  #requireToken(userId: string, tokenId: string): AccessTokenRecord {
    const token = this.#storage.accessTokens.get(tokenId);
    if (token?.userId !== userId) throw new ApiError(404, 'token_not_found', 'No such access token');
    return token;
  }

  /** What the actor holds at this very moment. A token never manages accounts, whoever its owner is. */
  #requireManager(actor: Actor): Rights {
    if (actor === 'system') {
      return { permissions: new Set(PERMISSIONS), restrictions: UNRESTRICTED, expiresAt: null };
    }
    const auth = this.renew(actor);
    requireSession(auth);
    if (!auth.permissions.has('users.manage')) {
      throw new ApiError(403, 'forbidden', 'Needs the permission users.manage');
    }
    return auth;
  }

  #toRights({ permissions, restrictions, expiresAt }: AccessTokenRecord): Rights {
    return { permissions: new Set(permissions.filter(isPermission)), restrictions, expiresAt };
  }

  /**
   * Checks what is new, and completes it with `base`. The dormant ceilings of `holder`, whoever asks, always go
   * along: they cannot be set by hand meanwhile, and would be missing the day they apply again.
   */
  #applyRestrictions(base: Restrictions, changes: RestrictionChanges = {}, holder: Restrictions): Restrictions {
    const { devices = base.devices, maxSensitivity = base.maxSensitivity } = changes;
    for (const id of devices ?? []) {
      if (!this.#storage.devices.get(id)) throw new ApiError(400, 'unknown_device', `No such device: ${id}`);
    }
    const known = [...base.ceilings, ...holder.ceilings];
    const given = changes.ceilings?.map(({ device, capability, max }): OwnCeiling => {
      // The limit of the device may have become lower since then, which is no reason to refuse the rest. Nor can
      // a dormant one be checked: it may stay, or be lowered.
      const previous = known.find(
        (ceiling) =>
          ceiling.device === device &&
          ceiling.capability === capability &&
          (ceiling.max === max || (ceiling.dormant && max < ceiling.max)),
      );
      if (!previous) requireOwnCeiling(this.#storage, { device, capability, max });
      return { device, capability, max, dormant: previous?.dormant ?? false };
    });
    const ceilings = given ? [...given, ...holder.ceilings.filter(({ dormant }) => dormant)] : base.ceilings;
    return { devices: devices && [...new Set(devices)], maxSensitivity, ceilings: lowestCeilings(ceilings) };
  }

  /**
   * Call inside a transaction: throwing undoes the change. Someone must always be able to manage users, for
   * good. And someone must hold everything, without which nobody could ever grant it again.
   */
  #keepingManagers(change: () => void): void {
    const count = () => {
      const lasting = this.listUsers().filter(
        (user) => !user.disabled && user.expiresAt === null && this.rightsOf(user).permissions.has('users.manage'),
      );
      const everything: Rights = { permissions: new Set(PERMISSIONS), restrictions: UNRESTRICTED, expiresAt: null };
      return { managers: lasting.length, full: lasting.filter((user) => isWithin(everything, this.rightsOf(user))).length };
    };
    const before = count();
    change();
    const after = count();
    if (after.managers === 0 || (before.full > 0 && after.full === 0)) {
      throw new ApiError(
        409,
        'last_administrator',
        'At least one active account must hold every permission, without restriction nor expiry',
      );
    }
  }

  // --- Expiry

  /** Ends what has expired, tells who relied on it, and comes back for the next. */
  #endExpired(): void {
    const now = Date.now();
    const users = this.#storage.expiries.usersConcerned(Math.min(this.#expiredUntil, now), now);
    this.#expiredUntil = now;
    try {
      if (users.length > 0) this.#storage.expiries.deleteSessionsOfExpired(now);
    } catch {
      // A full disk: they are refused in any case.
    }
    for (const id of users) this.#publish(id);
    this.#scheduleExpiry();
  }

  #scheduleExpiry(): void {
    clearTimeout(this.#expiryTimer);
    if (this.#isClosed) return;
    const next = this.#storage.expiries.next(this.#expiredUntil);
    if (next === null) return;
    const delay = Math.min(Math.max(next - Date.now(), 0), EXPIRY_CHECK_MS);
    this.#expiryTimer = setTimeout(() => this.#endExpired(), delay).unref();
  }

  #decoy(): Promise<string> {
    return (this.#decoyHash ??= this.#hash(generateSecret('nxs')));
  }

  #publish(userId: string): void {
    for (const listener of this.#listeners) listener(userId);
  }
}

export function requireSession({ credential }: Auth): void {
  if (credential.kind !== 'session') {
    throw new ApiError(403, 'token_not_allowed', 'An access token cannot do this, whatever it carries: sign in');
  }
}

function requireTokenPermissions(kind: TokenKind, permissions: readonly Permission[]): void {
  if (permissions.length === 0) throw new ApiError(400, 'permissions_required', 'An access token needs at least one permission');
  const refused = kind === 'mcp' ? permissions.filter((permission) => !MCP_PERMISSIONS.has(permission)) : [];
  if (refused.length > 0) {
    throw new ApiError(400, 'permission_not_for_mcp', `An MCP token cannot hold ${refused.join(', ')}`);
  }
}

/** Each kind of token has its own way in. */
export function requireTokenKind({ tokenKind }: Auth, wanted: TokenKind): void {
  if (tokenKind === null || tokenKind === wanted) return;
  if (wanted === 'api') throw new ApiError(403, 'mcp_token_only', 'An MCP token is only accepted by the MCP server');
  throw new ApiError(403, 'api_token_not_for_mcp', 'The MCP server only accepts an MCP token');
}

function requireWithin(target: Rights, holder: Rights): void {
  if (!isWithin(target, holder)) {
    throw new ApiError(403, 'exceeds_own_rights', 'This goes beyond what you hold yourself');
  }
}

function isRoleWithin(permissions: ReadonlySet<Permission>, holder: Rights): boolean {
  return [...permissions].every((permission) => holder.permissions.has(permission));
}

function requireRoleWithin(permissions: ReadonlySet<Permission>, holder: Rights): void {
  if (!isRoleWithin(permissions, holder)) {
    throw new ApiError(403, 'exceeds_own_rights', 'This role has permissions that you do not hold yourself');
  }
}

/** A past time is only accepted when it was already there. */
function applyExpiry(base: number | null, wanted: number | null | undefined): number | null {
  if (wanted === undefined || wanted === base) return base;
  if (wanted !== null && !(wanted > Date.now())) {
    throw new ApiError(400, 'expiry_in_past', 'The expiry must be a time to come');
  }
  return wanted;
}

function isPast(time: number | null): boolean {
  return time !== null && time <= Date.now();
}

function expired(statusCode: number, what: 'account' | 'token'): ApiError {
  const message = what === 'account' ? 'This account has expired' : 'This access token has expired';
  return new ApiError(statusCode, `${what}_expired`, message);
}
