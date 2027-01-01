import type { CapabilityValue, JsonObject, Sensitivity } from '@nexumplus/sdk';
import type { TokenKind } from '../access/permissions.ts';

/**
 * What the core needs from persistence. Calls are synchronous: the data is small and local, and it
 * keeps read-check-write sequences atomic inside `transaction`.
 */
export interface Storage {
  readonly roles: RoleRepository;
  readonly users: UserRepository;
  readonly sessions: SessionRepository;
  readonly accessTokens: AccessTokenRepository;
  readonly settings: SettingRepository;
  readonly integrations: IntegrationRepository;
  readonly community: CommunityRepository;
  readonly entries: EntryRepository;
  readonly devices: DeviceRepository;
  readonly ignoredDiscoveries: IgnoredDiscoveryRepository;
  readonly expiries: ExpiryRepository;
  readonly dashboards: DashboardRepository;
  readonly automations: AutomationRepository;
  readonly blueprints: BlueprintRepository;
  readonly audioClients: AudioClientRepository;
  /** Runs `work` atomically; everything is rolled back when it throws. Not nestable. */
  transaction<T>(work: () => T): T;
  /** Writes a copy, whole and by itself, to a new file. */
  backUpTo(path: string): Promise<void>;
  /** What someone would find different in such a copy. Throws when it cannot be read. */
  compareWith(path: string): Differences;
  close(): void;
}

/** Names of what is not the same, by kind. */
export interface Difference {
  /** There now, not in the copy. */
  added: string[];
  changed: string[];
  /** In the copy, no longer there now. */
  removed: string[];
}
export const COMPARED = ['devices', 'automations', 'blueprints', 'dashboards', 'integrations', 'entries', 'accounts', 'roles', 'tokens'] as const;
export type Differences = Record<(typeof COMPARED)[number], Difference> & {
  /** Whether any setting of the server or choice of an account is not the same. */
  settings: boolean;
};

export interface RoleRecord {
  id: string;
  name: string;
  /** Raw permission names, possibly unknown to this version. */
  permissions: string[];
  /** Comes with the server: it cannot be changed. */
  provided: boolean;
}

/** The highest value someone may ask of a capability, whatever its device allows. */
export interface OwnCeiling {
  device: string;
  capability: string;
  max: number;
  /** Its device was removed, or no longer has this capability: it applies again if they come back. */
  dormant: boolean;
}

/** What an account or a token may drive, besides its permissions. Null: no such restriction. */
export interface Restrictions {
  /** An empty list is no device at all. */
  devices: string[] | null;
  maxSensitivity: Sensitivity | null;
  ceilings: OwnCeiling[];
}

/** Times are milliseconds since the epoch. */
export interface UserRecord {
  id: string;
  username: string;
  displayName: string;
  roleId: string;
  passwordHash: string;
  disabled: boolean;
  createdAt: number;
  restrictions: Restrictions;
  /** Null: never. */
  expiresAt: number | null;
}

export interface SessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
}

export interface AccessTokenRecord {
  id: string;
  userId: string;
  /** Never changes. */
  kind: TokenKind;
  name: string;
  tokenHash: string;
  createdAt: number;
  lastUsedAt: number | null;
  /** Raw permission names. */
  permissions: string[];
  restrictions: Restrictions;
  expiresAt: number | null;
}

export interface RoleRepository {
  list(): RoleRecord[];
  insert(role: RoleRecord): void;
  /** Its name and permissions. */
  update(role: RoleRecord): void;
  /** Throws while an account uses it. */
  delete(id: string): void;
}

export interface UserRepository {
  count(): number;
  list(): UserRecord[];
  get(id: string): UserRecord | undefined;
  /** Case-insensitive. */
  findByUsername(username: string): UserRecord | undefined;
  insert(user: UserRecord): void;
  update(user: UserRecord): void;
  /** Also deletes the user's sessions and access tokens. */
  delete(id: string): void;
}

export interface SessionRepository {
  get(id: string): SessionRecord | undefined;
  findByTokenHash(tokenHash: string): SessionRecord | undefined;
  insert(session: SessionRecord): void;
  touch(id: string, lastUsedAt: number, expiresAt: number): void;
  delete(id: string): void;
  deleteForUser(userId: string, exceptId?: string): void;
  deleteExpired(now: number): void;
}

export interface AccessTokenRepository {
  get(id: string): AccessTokenRecord | undefined;
  listForUser(userId: string): AccessTokenRecord[];
  findByTokenHash(tokenHash: string): AccessTokenRecord | undefined;
  insert(token: AccessTokenRecord): void;
  /** Its name, permissions, restrictions and expiry. */
  update(token: AccessTokenRecord): void;
  touch(id: string, lastUsedAt: number): void;
  delete(id: string): void;
  deleteForUser(userId: string): void;
}

/** When accounts and tokens end, both together. */
export interface ExpiryRepository {
  /** The first one after that time. */
  next(after: number): number | null;
  /** Users who expired, or one of whose tokens did, after `after` and until `until`. */
  usersConcerned(after: number, until: number): string[];
  deleteSessionsOfExpired(now: number): void;
}

/** Small values of the installation itself, stored as JSON. The reader checks what it gets. */
export interface SettingRepository {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
}

/** Which integrations are enabled; the others are simply absent. */
export interface IntegrationRepository {
  listEnabled(): string[];
  setEnabled(id: string, enabled: boolean): void;
}

/** One version of a community integration whose files are in the data folder. */
export interface InstalledVersion {
  version: string;
  /** Of the archive it came in, in hexadecimal. */
  sha256: string;
  installedAt: number;
  /** For the previous one: the data of each entry when it was replaced, in case the later version changed it. */
  entryData?: Record<string, JsonObject>;
}

export interface CommunityRecord {
  id: string;
  name: string;
  /** `owner/name` on GitHub. */
  repository: string;
  /** Null once removed, while its entries are kept. */
  current: InstalledVersion | null;
  previous: InstalledVersion | null;
}

/** Community integrations. The others come with the server and are not stored. */
export interface CommunityRepository {
  list(): CommunityRecord[];
  get(id: string): CommunityRecord | undefined;
  /** Inserts or replaces. */
  save(record: CommunityRecord): void;
  delete(id: string): void;
}

/** One configured instance of an integration. */
export interface EntryRecord {
  id: string;
  integrationId: string;
  title: string;
  uniqueId: string | null;
  /** Belongs to the integration. May hold secrets: never sent to a client. */
  data: JsonObject;
  /** Ids of the discovered items this entry covers. */
  discovered: string[];
  createdAt: number;
}

export interface EntryRepository {
  list(): EntryRecord[];
  insert(entry: EntryRecord): void;
  updateData(id: string, data: JsonObject): void;
  /** Also deletes the devices of the entry and their limits. Ceilings of accounts and tokens become dormant. */
  delete(id: string): void;
}

export interface DeviceRecord {
  id: string;
  entryId: string;
  integrationId: string;
  /** Identifies the device within its integration. */
  key: string;
  name: string;
  /** The last description given by the integration, so that the device is known before it answers. */
  descriptor: unknown;
  createdAt: number;
}

export interface LimitRecord {
  capability: string;
  max: number | null;
  maxRise: number | null;
}

/** What someone chose instead of what the integration declares. Absent: as declared. */
export interface AdjustmentRecord {
  capability: string;
  safeValue?: CapabilityValue;
  sensitivity?: Sensitivity;
}

/** A browser or an app on which someone turned sound on. */
export interface AudioClientRecord {
  /** Chosen by it, at random. */
  id: string;
  name: string;
  userId: string;
  createdAt: number;
  lastSeenAt: number;
}

export interface AudioClientRepository {
  list(): AudioClientRecord[];
  get(id: string): AudioClientRecord | undefined;
  insert(client: AudioClientRecord): void;
  updateName(id: string, name: string): void;
  noteSeen(id: string, at: number): void;
  delete(id: string): void;
}

export interface DeviceRepository {
  get(id: string): DeviceRecord | undefined;
  listForEntry(entryId: string): DeviceRecord[];
  findByKey(integrationId: string, key: string): DeviceRecord | undefined;
  /** Who an id was ever given to, even if that device was removed since. */
  findIdOwner(id: string): { integrationId: string; key: string } | undefined;
  /** Also reserves the id for good. */
  insert(device: DeviceRecord): void;
  updateName(id: string, name: string): void;
  updateDescriptor(id: string, descriptor: unknown): void;
  delete(id: string): void;
  listLimits(deviceId: string): LimitRecord[];
  /** Without any value left, the limit is forgotten. */
  setLimit(deviceId: string, limit: LimitRecord): void;
  listAdjustments(deviceId: string): AdjustmentRecord[];
  /** Without any choice left, it is forgotten. */
  setAdjustment(deviceId: string, adjustment: AdjustmentRecord): void;
  /** Capabilities that a general stop leaves as they are. */
  listKeptAtStop(deviceId: string): string[];
  setKeptAtStop(deviceId: string, capability: string, isKept: boolean): void;
  /** Where each device that has a choice of its own is heard, hidden ones included. */
  listAudioTargets(): { deviceId: string; targets: string[] }[];
  /** Null: no choice of its own. */
  setAudioTargets(deviceId: string, targets: string[] | null): void;
  /** Says which capabilities the ceilings of accounts and tokens can apply to: the others become dormant. */
  noteLimitable(deviceId: string, capabilities: readonly string[]): void;
}

export interface IgnoredDiscoveryRecord {
  id: string;
  source: string;
  name: string;
  ignoredAt: number;
}

export interface IgnoredDiscoveryRepository {
  list(): IgnoredDiscoveryRecord[];
  insert(item: IgnoredDiscoveryRecord): void;
  delete(id: string): void;
}

/** One capability of a device, or one attribute. */
export interface ControlItem {
  device: string;
  capability: string;
}

export interface ValueItem {
  device: string;
  attribute: string;
}

/**
 * What a dashboard holds. It names devices without holding on to them: a card outlives the device it shows,
 * which `device_ids` never gives the id of to another.
 */
export type DashboardCard = { size: 'normal' | 'wide' } & (
  | { type: 'device'; device: string }
  | { type: 'controls'; title?: string; items: ControlItem[] }
  | { type: 'values'; title?: string; items: ValueItem[] }
  /** One of the cards the integration of the device brings. */
  | { type: 'integration'; device: string; card: string; config?: Record<string, unknown> }
  | { type: 'automation'; automation: string }
);

export interface DashboardSection {
  title?: string;
  cards: DashboardCard[];
}

export interface DashboardRecord {
  id: string;
  /** Null for the one that comes with the server, until someone names it. */
  name: string | null;
  icon: string | null;
  /** Role ids. Null: everyone. */
  roles: string[] | null;
  /** Null: automatic, one card per device. */
  sections: DashboardSection[] | null;
}

export interface DashboardRepository {
  /** In the order people chose. */
  list(): DashboardRecord[];
  /** At the end. */
  insert(dashboard: DashboardRecord): void;
  update(dashboard: DashboardRecord): void;
  /** Whoever opened on it has no choice any more. */
  delete(id: string): void;
  reorder(ids: readonly string[]): void;
  /** The one an account chose to open on. */
  getOpening(userId: string): string | undefined;
  /** Null: no choice. */
  setOpening(userId: string, id: string | null): void;
}

/** Whose rights an automation has: an account, or one of its access tokens and never more than that token. */
export interface AutomationOwner {
  userId: string;
  /** Names as they were, for the day the account or the token is gone. */
  userName: string;
  tokenId: string | null;
  tokenName: string | null;
}

export interface AutomationRecord {
  id: string;
  name: string;
  icon: string | null;
  enabled: boolean;
  /** Ids of the roles that may start it. Null: every role. */
  starters: string[] | null;
  owner: AutomationOwner;
  /** YAML, as it was written. */
  text: string;
  /** When its text was last saved. */
  savedAt: number;
  createdAt: number;
}

export interface AutomationRepository {
  /** From the oldest. */
  list(): AutomationRecord[];
  insert(automation: AutomationRecord): void;
  update(automation: AutomationRecord): void;
  delete(id: string): void;
}

export interface BlueprintRecord {
  id: string;
  /** Both as its text says: kept apart for whoever reads the table. */
  kind: 'automation' | 'actions';
  name: string;
  /** YAML, as it was written. */
  text: string;
  /** The GitHub address it came from. Null when it was written or pasted here. */
  source: string | null;
  /** SHA-256 of the text, in hexadecimal. */
  hash: string;
  /** Who last saved it. */
  savedBy: AutomationOwner;
  savedAt: number;
  createdAt: number;
}

export interface BlueprintRepository {
  /** From the oldest. */
  list(): BlueprintRecord[];
  insert(blueprint: BlueprintRecord): void;
  update(blueprint: BlueprintRecord): void;
  delete(id: string): void;
}
