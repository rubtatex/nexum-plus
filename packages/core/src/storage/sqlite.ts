import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { backUp } from './backup.ts';
import { compare } from './compare.ts';
import type { CapabilityValue, JsonObject, Sensitivity } from '@nexumplus/sdk';
import { MIGRATIONS, type Migration } from './migrations.ts';
import type {
  AccessTokenRecord,
  AccessTokenRepository,
  AudioClientRecord,
  AudioClientRepository,
  AutomationRecord,
  AutomationRepository,
  BlueprintRecord,
  BlueprintRepository,
  CommunityRecord,
  CommunityRepository,
  DashboardRecord,
  DashboardRepository,
  DashboardSection,
  DeviceRecord,
  DeviceRepository,
  EntryRecord,
  EntryRepository,
  ExpiryRepository,
  IgnoredDiscoveryRecord,
  IgnoredDiscoveryRepository,
  InstalledVersion,
  IntegrationRepository,
  LimitRecord,
  OwnCeiling,
  Restrictions,
  RoleRecord,
  RoleRepository,
  SessionRecord,
  SessionRepository,
  SettingRepository,
  Storage,
  UserRecord,
  UserRepository,
} from './storage.ts';

/** Opens (and creates or upgrades) the database. `path` may be `:memory:`. */
export function openSqliteStorage(path: string): Storage {
  const db = new DatabaseSync(path);
  try {
    // WAL with synchronous=NORMAL avoids a disk flush on every write, which spares the SD card.
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 3000;
    `);
    migrate(db, MIGRATIONS);
    return {
      roles: createRoleRepository(db),
      users: createUserRepository(db),
      sessions: createSessionRepository(db),
      accessTokens: createAccessTokenRepository(db),
      settings: createSettingRepository(db),
      integrations: createIntegrationRepository(db),
      community: createCommunityRepository(db),
      entries: createEntryRepository(db),
      devices: createDeviceRepository(db),
      ignoredDiscoveries: createIgnoredDiscoveryRepository(db),
      expiries: createExpiryRepository(db),
      dashboards: createDashboardRepository(db),
      automations: createAutomationRepository(db),
      blueprints: createBlueprintRepository(db),
      audioClients: createAudioClientRepository(db),
      transaction: (work) => transaction(db, work),
      backUpTo: (path) => backUp(db, path),
      compareWith: (path) => compare(db, path),
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

export function migrate(db: DatabaseSync, migrations: readonly Migration[]): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  const current = row.user_version;
  const latest = migrations.at(-1)?.version ?? 0;
  if (current > latest) {
    throw new Error(`The database (version ${current}) was written by a newer release (this one knows ${latest})`);
  }
  for (const migration of migrations) {
    if (migration.version <= current) continue;
    transaction(db, () => {
      db.exec(migration.sql);
      db.exec(`PRAGMA user_version = ${migration.version}`);
    });
  }
}

function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

/** Prepares a query once; the caller states the row type its columns produce. */
function query<Row>(db: DatabaseSync, sql: string) {
  const statement = db.prepare(sql);
  return {
    get: (...params: SQLInputValue[]) => statement.get(...params) as Row | undefined,
    all: (...params: SQLInputValue[]) => statement.all(...params) as Row[],
    run: (...params: SQLInputValue[]) => void statement.run(...params),
  };
}

function createRoleRepository(db: DatabaseSync): RoleRepository {
  const roles = query<{ id: string; name: string; provided: number }>(
    db,
    'SELECT id, name, provided FROM roles ORDER BY rowid',
  );
  const permissions = query<{ permission: string }>(
    db,
    'SELECT permission FROM role_permissions WHERE role_id = ?',
  );
  const insert = query(db, 'INSERT INTO roles (id, name, provided) VALUES (?, ?, ?)');
  const rename = query(db, 'UPDATE roles SET name = ? WHERE id = ?');
  const remove = query(db, 'DELETE FROM roles WHERE id = ?');
  const grant = query(db, 'INSERT INTO role_permissions (role_id, permission) VALUES (?, ?)');
  const clear = query(db, 'DELETE FROM role_permissions WHERE role_id = ?');
  return {
    list: () =>
      roles.all().map(
        (role): RoleRecord => ({
          id: role.id,
          name: role.name,
          permissions: permissions.all(role.id).map((row) => row.permission),
          provided: role.provided !== 0,
        }),
      ),
    insert: (role) => {
      insert.run(role.id, role.name, Number(role.provided));
      for (const permission of role.permissions) grant.run(role.id, permission);
    },
    update: (role) => {
      rename.run(role.name, role.id);
      clear.run(role.id);
      for (const permission of role.permissions) grant.run(role.id, permission);
    },
    delete: (id) => remove.run(id),
  };
}

interface RestrictionColumns {
  onlyDevices: number;
  maxSensitivity: string | null;
}

const RESTRICTION_COLUMNS = `only_devices AS onlyDevices, max_sensitivity AS maxSensitivity, expires_at AS expiresAt`;

/** The lists behind the restrictions of an account or of a token, which are stored alike. */
function createRestrictionLists(db: DatabaseSync, owner: 'user' | 'token') {
  const devices = query<{ id: string }>(
    db,
    `SELECT device_id AS id FROM ${owner}_devices WHERE owner_id = ? ORDER BY device_id`,
  );
  const ceilings = query<Omit<OwnCeiling, 'dormant'> & { dormant: number }>(
    db,
    `SELECT device_id AS device, capability, max,
       (capability_gone OR NOT EXISTS (SELECT 1 FROM devices WHERE id = device_id)) AS dormant
     FROM ${owner}_ceilings WHERE owner_id = ? ORDER BY device_id, capability`,
  );
  const addDevice = query(db, `INSERT INTO ${owner}_devices (owner_id, device_id) VALUES (?, ?)`);
  const addCeiling = query(
    db,
    `INSERT INTO ${owner}_ceilings (owner_id, device_id, capability, max, capability_gone) VALUES (?, ?, ?, ?, ?)`,
  );
  const clearDevices = query(db, `DELETE FROM ${owner}_devices WHERE owner_id = ?`);
  const clearCeilings = query(db, `DELETE FROM ${owner}_ceilings WHERE owner_id = ?`);
  return {
    read: (id: string, { onlyDevices, maxSensitivity }: RestrictionColumns): Restrictions => ({
      devices: onlyDevices === 0 ? null : devices.all(id).map((row) => row.id),
      maxSensitivity: maxSensitivity as Sensitivity | null,
      ceilings: ceilings.all(id).map((row) => ({ ...row, dormant: row.dormant !== 0 })),
    }),
    write: (id: string, restrictions: Restrictions): void => {
      clearDevices.run(id);
      clearCeilings.run(id);
      for (const device of restrictions.devices ?? []) addDevice.run(id, device);
      for (const { device, capability, max, dormant } of restrictions.ceilings) {
        addCeiling.run(id, device, capability, max, Number(dormant));
      }
    },
  };
}

function createExpiryRepository(db: DatabaseSync): ExpiryRepository {
  const next = query<{ at: number | null }>(
    db,
    `SELECT min(expires_at) AS at FROM
       (SELECT expires_at FROM users UNION ALL SELECT expires_at FROM access_tokens) WHERE expires_at > ?`,
  );
  const concerned = query<{ id: string }>(
    db,
    `SELECT id FROM users WHERE expires_at > ?1 AND expires_at <= ?2
     UNION SELECT user_id FROM access_tokens WHERE expires_at > ?1 AND expires_at <= ?2`,
  );
  const deleteSessions = query(
    db,
    'DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE expires_at <= ?)',
  );
  return {
    next: (after) => next.get(after)?.at ?? null,
    usersConcerned: (after, until) => concerned.all(after, until).map(({ id }) => id),
    deleteSessionsOfExpired: (now) => deleteSessions.run(now),
  };
}

function createUserRepository(db: DatabaseSync): UserRepository {
  type Row = Omit<UserRecord, 'disabled' | 'restrictions'> & RestrictionColumns & { disabled: number };
  const columns = `id, username, display_name AS displayName, role_id AS roleId,
    password_hash AS passwordHash, disabled, created_at AS createdAt, ${RESTRICTION_COLUMNS}`;
  const lists = createRestrictionLists(db, 'user');
  const toRecord = ({ onlyDevices, maxSensitivity, ...row }: Row): UserRecord => ({
    ...row,
    disabled: row.disabled !== 0,
    restrictions: lists.read(row.id, { onlyDevices, maxSensitivity }),
  });

  const count = query<{ total: number }>(db, 'SELECT count(*) AS total FROM users');
  const list = query<Row>(db, `SELECT ${columns} FROM users ORDER BY created_at, username`);
  const byId = query<Row>(db, `SELECT ${columns} FROM users WHERE id = ?`);
  const byUsername = query<Row>(db, `SELECT ${columns} FROM users WHERE username = ?`);
  const insert = query(
    db,
    `INSERT INTO users (id, username, display_name, role_id, password_hash, disabled, created_at,
       only_devices, max_sensitivity, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const update = query(
    db,
    `UPDATE users SET username = ?, display_name = ?, role_id = ?, password_hash = ?, disabled = ?,
       only_devices = ?, max_sensitivity = ?, expires_at = ?
     WHERE id = ?`,
  );
  const remove = query(db, 'DELETE FROM users WHERE id = ?');

  return {
    count: () => count.get()?.total ?? 0,
    list: () => list.all().map(toRecord),
    get: (id) => {
      const row = byId.get(id);
      return row && toRecord(row);
    },
    findByUsername: (username) => {
      const row = byUsername.get(username);
      return row && toRecord(row);
    },
    insert: (user) => {
      insert.run(
        user.id,
        user.username,
        user.displayName,
        user.roleId,
        user.passwordHash,
        Number(user.disabled),
        user.createdAt,
        Number(user.restrictions.devices !== null),
        user.restrictions.maxSensitivity,
        user.expiresAt,
      );
      lists.write(user.id, user.restrictions);
    },
    update: (user) => {
      update.run(
        user.username,
        user.displayName,
        user.roleId,
        user.passwordHash,
        Number(user.disabled),
        Number(user.restrictions.devices !== null),
        user.restrictions.maxSensitivity,
        user.expiresAt,
        user.id,
      );
      lists.write(user.id, user.restrictions);
    },
    delete: (id) => remove.run(id),
  };
}

function createSessionRepository(db: DatabaseSync): SessionRepository {
  const columns = `id, user_id AS userId, token_hash AS tokenHash, created_at AS createdAt,
    last_used_at AS lastUsedAt, expires_at AS expiresAt`;
  const byId = query<SessionRecord>(db, `SELECT ${columns} FROM sessions WHERE id = ?`);
  const byHash = query<SessionRecord>(db, `SELECT ${columns} FROM sessions WHERE token_hash = ?`);
  const insert = query(
    db,
    `INSERT INTO sessions (id, user_id, token_hash, created_at, last_used_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const touch = query(db, 'UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE id = ?');
  const remove = query(db, 'DELETE FROM sessions WHERE id = ?');
  const removeForUser = query(db, 'DELETE FROM sessions WHERE user_id = ? AND id <> ?');
  const removeExpired = query(db, 'DELETE FROM sessions WHERE expires_at <= ?');

  return {
    get: (id) => byId.get(id),
    findByTokenHash: (tokenHash) => byHash.get(tokenHash),
    insert: (session) =>
      insert.run(
        session.id,
        session.userId,
        session.tokenHash,
        session.createdAt,
        session.lastUsedAt,
        session.expiresAt,
      ),
    touch: (id, lastUsedAt, expiresAt) => touch.run(lastUsedAt, expiresAt, id),
    delete: (id) => remove.run(id),
    deleteForUser: (userId, exceptId = '') => removeForUser.run(userId, exceptId),
    deleteExpired: (now) => removeExpired.run(now),
  };
}

function createAccessTokenRepository(db: DatabaseSync): AccessTokenRepository {
  type Row = Omit<AccessTokenRecord, 'permissions' | 'restrictions'> & RestrictionColumns & { permissions: string | null };
  const columns = `id, user_id AS userId, kind, name, token_hash AS tokenHash, created_at AS createdAt,
    last_used_at AS lastUsedAt, permissions, ${RESTRICTION_COLUMNS}`;
  const lists = createRestrictionLists(db, 'token');
  const toRecord = ({ onlyDevices, maxSensitivity, ...row }: Row): AccessTokenRecord => ({
    ...row,
    // None is stored as NULL any more: it would give nothing.
    permissions: JSON.parse(row.permissions ?? '[]') as string[],
    restrictions: lists.read(row.id, { onlyDevices, maxSensitivity }),
  });
  const byId = query<Row>(db, `SELECT ${columns} FROM access_tokens WHERE id = ?`);
  const byUser = query<Row>(db, `SELECT ${columns} FROM access_tokens WHERE user_id = ? ORDER BY created_at, id`);
  const byHash = query<Row>(db, `SELECT ${columns} FROM access_tokens WHERE token_hash = ?`);
  const insert = query(
    db,
    `INSERT INTO access_tokens (id, user_id, kind, name, token_hash, created_at, last_used_at, permissions,
       only_devices, max_sensitivity, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const update = query(
    db,
    `UPDATE access_tokens SET name = ?, permissions = ?, only_devices = ?, max_sensitivity = ?, expires_at = ?
     WHERE id = ?`,
  );
  const touch = query(db, 'UPDATE access_tokens SET last_used_at = ? WHERE id = ?');
  const remove = query(db, 'DELETE FROM access_tokens WHERE id = ?');
  const removeForUser = query(db, 'DELETE FROM access_tokens WHERE user_id = ?');
  const rightsOf = ({ permissions, restrictions, expiresAt }: AccessTokenRecord) =>
    [
      JSON.stringify(permissions),
      Number(restrictions.devices !== null),
      restrictions.maxSensitivity,
      expiresAt,
    ] as const;

  return {
    get: (id) => {
      const row = byId.get(id);
      return row && toRecord(row);
    },
    listForUser: (userId) => byUser.all(userId).map(toRecord),
    findByTokenHash: (tokenHash) => {
      const row = byHash.get(tokenHash);
      return row && toRecord(row);
    },
    insert: (token) => {
      const { id, userId, kind, name, tokenHash, createdAt, lastUsedAt } = token;
      insert.run(id, userId, kind, name, tokenHash, createdAt, lastUsedAt, ...rightsOf(token));
      lists.write(id, token.restrictions);
    },
    update: (token) => {
      update.run(token.name, ...rightsOf(token), token.id);
      lists.write(token.id, token.restrictions);
    },
    touch: (id, lastUsedAt) => touch.run(lastUsedAt, id),
    delete: (id) => remove.run(id),
    deleteForUser: (userId) => removeForUser.run(userId),
  };
}

function createSettingRepository(db: DatabaseSync): SettingRepository {
  const byKey = query<{ value: string }>(db, 'SELECT value FROM settings WHERE key = ?');
  const upsert = query(
    db,
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  );
  return {
    get: (key) => {
      const row = byKey.get(key);
      return row && (JSON.parse(row.value) as unknown);
    },
    set: (key, value) => upsert.run(key, JSON.stringify(value)),
  };
}

function createIntegrationRepository(db: DatabaseSync): IntegrationRepository {
  const list = query<{ id: string }>(db, 'SELECT id FROM enabled_integrations');
  const insert = query(db, 'INSERT OR IGNORE INTO enabled_integrations (id) VALUES (?)');
  const remove = query(db, 'DELETE FROM enabled_integrations WHERE id = ?');
  return {
    listEnabled: () => list.all().map((row) => row.id),
    setEnabled: (id, enabled) => (enabled ? insert : remove).run(id),
  };
}

function createCommunityRepository(db: DatabaseSync): CommunityRepository {
  type Row = Omit<CommunityRecord, 'current' | 'previous'> & { current: string | null; previous: string | null };
  const columns = 'id, name, repository, current, previous';
  const list = query<Row>(db, `SELECT ${columns} FROM community_integrations ORDER BY id`);
  const byId = query<Row>(db, `SELECT ${columns} FROM community_integrations WHERE id = ?`);
  const upsert = query(db, `INSERT OR REPLACE INTO community_integrations (${columns}) VALUES (?, ?, ?, ?, ?)`);
  const remove = query(db, 'DELETE FROM community_integrations WHERE id = ?');
  const parse = (version: string | null) => (version === null ? null : (JSON.parse(version) as InstalledVersion));
  const toRecord = ({ current, previous, ...row }: Row): CommunityRecord => ({
    ...row,
    current: parse(current),
    previous: parse(previous),
  });
  return {
    list: () => list.all().map(toRecord),
    get: (id) => {
      const row = byId.get(id);
      return row && toRecord(row);
    },
    save: ({ id, name, repository, current, previous }) =>
      upsert.run(id, name, repository, current && JSON.stringify(current), previous && JSON.stringify(previous)),
    delete: (id) => remove.run(id),
  };
}

function createEntryRepository(db: DatabaseSync): EntryRepository {
  type Row = Omit<EntryRecord, 'data' | 'discovered'> & { data: string; discovered: string };
  const list = query<Row>(
    db,
    `SELECT id, integration_id AS integrationId, title, unique_id AS uniqueId, data, discovered,
       created_at AS createdAt
     FROM entries ORDER BY created_at, id`,
  );
  const insert = query(
    db,
    `INSERT INTO entries (id, integration_id, title, unique_id, data, discovered, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const updateData = query(db, 'UPDATE entries SET data = ? WHERE id = ?');
  const remove = query(db, 'DELETE FROM entries WHERE id = ?');
  return {
    list: () =>
      list.all().map((row) => ({
        ...row,
        data: JSON.parse(row.data) as JsonObject,
        discovered: JSON.parse(row.discovered) as string[],
      })),
    insert: (entry) =>
      insert.run(
        entry.id,
        entry.integrationId,
        entry.title,
        entry.uniqueId,
        JSON.stringify(entry.data),
        JSON.stringify(entry.discovered),
        entry.createdAt,
      ),
    updateData: (id, data) => updateData.run(JSON.stringify(data), id),
    delete: (id) => remove.run(id),
  };
}

function createDeviceRepository(db: DatabaseSync): DeviceRepository {
  type Row = Omit<DeviceRecord, 'descriptor'> & { descriptor: string };
  const columns = `id, entry_id AS entryId, integration_id AS integrationId, device_key AS key, name,
    descriptor, created_at AS createdAt`;
  const toRecord = (row: Row): DeviceRecord => ({ ...row, descriptor: JSON.parse(row.descriptor) as unknown });

  const byId = query<Row>(db, `SELECT ${columns} FROM devices WHERE id = ?`);
  const byEntry = query<Row>(db, `SELECT ${columns} FROM devices WHERE entry_id = ? ORDER BY created_at, id`);
  const byKey = query<Row>(db, `SELECT ${columns} FROM devices WHERE integration_id = ? AND device_key = ?`);
  const idOwner = query<{ integrationId: string; key: string }>(
    db,
    'SELECT integration_id AS integrationId, device_key AS key FROM device_ids WHERE id = ?',
  );
  const reserveId = query(
    db,
    'INSERT OR IGNORE INTO device_ids (id, integration_id, device_key) VALUES (?, ?, ?)',
  );
  const insert = query(
    db,
    `INSERT INTO devices (id, entry_id, integration_id, device_key, name, descriptor, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const updateName = query(db, 'UPDATE devices SET name = ? WHERE id = ?');
  const updateDescriptor = query(db, 'UPDATE devices SET descriptor = ? WHERE id = ?');
  const remove = query(db, 'DELETE FROM devices WHERE id = ?');
  const limits = query<LimitRecord>(
    db,
    'SELECT capability, max, max_rise AS maxRise FROM device_limits WHERE device_id = ?',
  );
  const upsertLimit = query(
    db,
    `INSERT INTO device_limits (device_id, capability, max, max_rise) VALUES (?, ?, ?, ?)
     ON CONFLICT (device_id, capability) DO UPDATE SET max = excluded.max, max_rise = excluded.max_rise`,
  );
  const removeLimit = query(db, 'DELETE FROM device_limits WHERE device_id = ? AND capability = ?');
  const adjustments = query<{ capability: string; safeValue: string | null; sensitivity: string | null }>(
    db,
    'SELECT capability, safe_value AS safeValue, sensitivity FROM device_adjustments WHERE device_id = ?',
  );
  const upsertAdjustment = query(
    db,
    `INSERT INTO device_adjustments (device_id, capability, safe_value, sensitivity) VALUES (?, ?, ?, ?)
     ON CONFLICT (device_id, capability) DO UPDATE
       SET safe_value = excluded.safe_value, sensitivity = excluded.sensitivity`,
  );
  const removeAdjustment = query(db, 'DELETE FROM device_adjustments WHERE device_id = ? AND capability = ?');
  const keptAtStop = query<{ capability: string }>(db, 'SELECT capability FROM kept_at_stop WHERE device_id = ?');
  const keepAtStop = query(db, 'INSERT OR IGNORE INTO kept_at_stop (device_id, capability) VALUES (?, ?)');
  const releaseAtStop = query(db, 'DELETE FROM kept_at_stop WHERE device_id = ? AND capability = ?');

  const audioTargets = query<{ deviceId: string; targets: string }>(db, 'SELECT device_id AS deviceId, targets FROM device_audio');
  const chooseAudio = query(
    db,
    'INSERT INTO device_audio (device_id, targets) VALUES (?, ?) ON CONFLICT (device_id) DO UPDATE SET targets = excluded.targets',
  );
  const forgetAudio = query(db, 'DELETE FROM device_audio WHERE device_id = ?');

  const noteCeilings = (['user', 'token'] as const).map((owner) =>
    query(
      db,
      `UPDATE ${owner}_ceilings SET capability_gone = capability NOT IN (SELECT value FROM json_each(?)) WHERE device_id = ?`,
    ),
  );

  return {
    get: (id) => {
      const row = byId.get(id);
      return row && toRecord(row);
    },
    listForEntry: (entryId) => byEntry.all(entryId).map(toRecord),
    findByKey: (integrationId, key) => {
      const row = byKey.get(integrationId, key);
      return row && toRecord(row);
    },
    findIdOwner: (id) => idOwner.get(id),
    insert: (device) =>
      transaction(db, () => {
        reserveId.run(device.id, device.integrationId, device.key);
        insert.run(
          device.id,
          device.entryId,
          device.integrationId,
          device.key,
          device.name,
          JSON.stringify(device.descriptor),
          device.createdAt,
        );
      }),
    updateName: (id, name) => updateName.run(name, id),
    updateDescriptor: (id, descriptor) => updateDescriptor.run(JSON.stringify(descriptor), id),
    delete: (id) => remove.run(id),
    listLimits: (deviceId) => limits.all(deviceId),
    setLimit: (deviceId, { capability, max, maxRise }) => {
      if (max === null && maxRise === null) removeLimit.run(deviceId, capability);
      else upsertLimit.run(deviceId, capability, max, maxRise);
    },
    listAdjustments: (deviceId) =>
      adjustments.all(deviceId).map(({ capability, safeValue, sensitivity }) => ({
        capability,
        ...(safeValue !== null && { safeValue: JSON.parse(safeValue) as CapabilityValue }),
        ...(sensitivity !== null && { sensitivity: sensitivity as Sensitivity }),
      })),
    setAdjustment: (deviceId, { capability, safeValue, sensitivity }) => {
      if (safeValue === undefined && sensitivity === undefined) removeAdjustment.run(deviceId, capability);
      else {
        const value = safeValue === undefined ? null : JSON.stringify(safeValue);
        upsertAdjustment.run(deviceId, capability, value, sensitivity ?? null);
      }
    },
    listKeptAtStop: (deviceId) => keptAtStop.all(deviceId).map(({ capability }) => capability),
    setKeptAtStop: (deviceId, capability, isKept) => {
      (isKept ? keepAtStop : releaseAtStop).run(deviceId, capability);
    },
    listAudioTargets: () => audioTargets.all().map(({ deviceId, targets }) => ({ deviceId, targets: JSON.parse(targets) as string[] })),
    setAudioTargets: (deviceId, targets) => {
      if (targets) chooseAudio.run(deviceId, JSON.stringify(targets));
      else forgetAudio.run(deviceId);
    },
    noteLimitable: (deviceId, capabilities) => {
      for (const note of noteCeilings) note.run(JSON.stringify(capabilities), deviceId);
    },
  };
}

function createAudioClientRepository(db: DatabaseSync): AudioClientRepository {
  const columns = 'id, name, user_id AS userId, created_at AS createdAt, last_seen_at AS lastSeenAt';
  const list = query<AudioClientRecord>(db, `SELECT ${columns} FROM audio_clients ORDER BY created_at, id`);
  const byId = query<AudioClientRecord>(db, `SELECT ${columns} FROM audio_clients WHERE id = ?`);
  const insert = query(db, 'INSERT INTO audio_clients (id, name, user_id, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)');
  const updateName = query(db, 'UPDATE audio_clients SET name = ? WHERE id = ?');
  const noteSeen = query(db, 'UPDATE audio_clients SET last_seen_at = ? WHERE id = ?');
  const remove = query(db, 'DELETE FROM audio_clients WHERE id = ?');
  return {
    list: () => list.all(),
    get: (id) => byId.get(id),
    insert: ({ id, name, userId, createdAt, lastSeenAt }) => insert.run(id, name, userId, createdAt, lastSeenAt),
    updateName: (id, name) => updateName.run(name, id),
    noteSeen: (id, at) => noteSeen.run(at, id),
    delete: (id) => remove.run(id),
  };
}

function createIgnoredDiscoveryRepository(db: DatabaseSync): IgnoredDiscoveryRepository {
  const list = query<IgnoredDiscoveryRecord>(
    db,
    'SELECT id, source, name, ignored_at AS ignoredAt FROM ignored_discoveries ORDER BY ignored_at, id',
  );
  const insert = query(
    db,
    'INSERT OR REPLACE INTO ignored_discoveries (id, source, name, ignored_at) VALUES (?, ?, ?, ?)',
  );
  const remove = query(db, 'DELETE FROM ignored_discoveries WHERE id = ?');
  return {
    list: () => list.all(),
    insert: (item) => insert.run(item.id, item.source, item.name, item.ignoredAt),
    delete: (id) => remove.run(id),
  };
}

function createDashboardRepository(db: DatabaseSync): DashboardRepository {
  type Row = Pick<DashboardRecord, 'id' | 'name' | 'icon'> & { onlyRoles: number; sections: string | null };
  const list = query<Row>(
    db,
    'SELECT id, name, icon, only_roles AS onlyRoles, sections FROM dashboards ORDER BY position, id',
  );
  const roles = query<{ id: string }>(
    db,
    'SELECT role_id AS id FROM dashboard_roles WHERE dashboard_id = ? ORDER BY role_id',
  );
  const insert = query(
    db,
    `INSERT INTO dashboards (id, position, name, icon, only_roles, sections)
     VALUES (?, (SELECT coalesce(max(position), -1) + 1 FROM dashboards), ?, ?, ?, ?)`,
  );
  const update = query(db, 'UPDATE dashboards SET name = ?, icon = ?, only_roles = ?, sections = ? WHERE id = ?');
  const remove = query(db, 'DELETE FROM dashboards WHERE id = ?');
  const move = query(db, 'UPDATE dashboards SET position = ? WHERE id = ?');
  const clearRoles = query(db, 'DELETE FROM dashboard_roles WHERE dashboard_id = ?');
  const addRole = query(db, 'INSERT INTO dashboard_roles (dashboard_id, role_id) VALUES (?, ?)');
  const opening = query<{ id: string }>(db, 'SELECT dashboard_id AS id FROM opening_dashboards WHERE user_id = ?');
  const choose = query(db, 'INSERT OR REPLACE INTO opening_dashboards (user_id, dashboard_id) VALUES (?, ?)');
  const forget = query(db, 'DELETE FROM opening_dashboards WHERE user_id = ?');
  const columnsOf = ({ name, icon, roles, sections }: DashboardRecord) =>
    [name, icon, Number(roles !== null), sections && JSON.stringify(sections)] as const;
  const writeRoles = ({ id, roles }: DashboardRecord) => {
    clearRoles.run(id);
    for (const role of roles ?? []) addRole.run(id, role);
  };
  return {
    list: () =>
      list.all().map(({ onlyRoles, sections, ...row }) => ({
        ...row,
        roles: onlyRoles === 0 ? null : roles.all(row.id).map(({ id }) => id),
        sections: sections === null ? null : (JSON.parse(sections) as DashboardSection[]),
      })),
    insert: (dashboard) => {
      insert.run(dashboard.id, ...columnsOf(dashboard));
      writeRoles(dashboard);
    },
    update: (dashboard) => {
      update.run(...columnsOf(dashboard), dashboard.id);
      writeRoles(dashboard);
    },
    delete: (id) => remove.run(id),
    reorder: (ids) => ids.forEach((id, position) => move.run(position, id)),
    getOpening: (userId) => opening.get(userId)?.id,
    setOpening: (userId, id) => (id === null ? forget.run(userId) : choose.run(userId, id)),
  };
}

function createBlueprintRepository(db: DatabaseSync): BlueprintRepository {
  type Row = Omit<BlueprintRecord, 'savedBy'> & BlueprintRecord['savedBy'];
  const list = query<Row>(
    db,
    `SELECT id, kind, name, content AS text, source, hash, saved_by_user_id AS userId, saved_by_user_name AS userName,
       saved_by_token_id AS tokenId, saved_by_token_name AS tokenName, saved_at AS savedAt, created_at AS createdAt
     FROM blueprints ORDER BY created_at, rowid`,
  );
  const insert = query(
    db,
    `INSERT INTO blueprints (kind, name, content, source, hash, saved_by_user_id, saved_by_user_name, saved_by_token_id,
       saved_by_token_name, saved_at, created_at, id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const update = query(
    db,
    `UPDATE blueprints SET kind = ?, name = ?, content = ?, source = ?, hash = ?, saved_by_user_id = ?, saved_by_user_name = ?,
       saved_by_token_id = ?, saved_by_token_name = ?, saved_at = ?, created_at = ?
     WHERE id = ?`,
  );
  const remove = query(db, 'DELETE FROM blueprints WHERE id = ?');
  const write = (statement: typeof insert, { id, kind, name, text, source, hash, savedBy, savedAt, createdAt }: BlueprintRecord) => {
    const { userId, userName, tokenId, tokenName } = savedBy;
    statement.run(kind, name, text, source, hash, userId, userName, tokenId, tokenName, savedAt, createdAt, id);
  };
  return {
    list: () => list.all().map(({ userId, userName, tokenId, tokenName, ...row }) => ({ ...row, savedBy: { userId, userName, tokenId, tokenName } })),
    insert: (blueprint) => write(insert, blueprint),
    update: (blueprint) => write(update, blueprint),
    delete: (id) => remove.run(id),
  };
}

function createAutomationRepository(db: DatabaseSync): AutomationRepository {
  type Row = Pick<AutomationRecord, 'id' | 'name' | 'icon' | 'text' | 'savedAt' | 'createdAt'> &
    AutomationRecord['owner'] & { enabled: number; onlyRoles: number };
  const list = query<Row>(
    db,
    `SELECT id, name, icon, enabled, only_roles AS onlyRoles, owner_user_id AS userId, owner_user_name AS userName,
       owner_token_id AS tokenId, owner_token_name AS tokenName, content AS text, saved_at AS savedAt, created_at AS createdAt
     FROM automations ORDER BY created_at, rowid`,
  );
  const roles = query<{ id: string }>(
    db,
    'SELECT role_id AS id FROM automation_roles WHERE automation_id = ? ORDER BY role_id',
  );
  const insert = query(
    db,
    `INSERT INTO automations (name, icon, enabled, only_roles, owner_user_id, owner_user_name, owner_token_id,
       owner_token_name, content, saved_at, created_at, id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const update = query(
    db,
    `UPDATE automations SET name = ?, icon = ?, enabled = ?, only_roles = ?, owner_user_id = ?, owner_user_name = ?,
       owner_token_id = ?, owner_token_name = ?, content = ?, saved_at = ?, created_at = ?
     WHERE id = ?`,
  );
  const remove = query(db, 'DELETE FROM automations WHERE id = ?');
  const clearRoles = query(db, 'DELETE FROM automation_roles WHERE automation_id = ?');
  const addRole = query(db, 'INSERT INTO automation_roles (automation_id, role_id) VALUES (?, ?)');
  const write = (statement: typeof insert, automation: AutomationRecord) => {
    const { id, name, icon, enabled, starters, owner, text, savedAt, createdAt } = automation;
    const { userId, userName, tokenId, tokenName } = owner;
    const flags = [Number(enabled), Number(starters !== null)] as const;
    statement.run(name, icon, ...flags, userId, userName, tokenId, tokenName, text, savedAt, createdAt, id);
    clearRoles.run(id);
    for (const role of starters ?? []) addRole.run(id, role);
  };
  return {
    list: () =>
      list.all().map(({ enabled, onlyRoles, userId, userName, tokenId, tokenName, ...row }) => ({
        ...row,
        enabled: enabled !== 0,
        starters: onlyRoles === 0 ? null : roles.all(row.id).map(({ id }) => id),
        owner: { userId, userName, tokenId, tokenName },
      })),
    insert: (automation) => write(insert, automation),
    update: (automation) => write(update, automation),
    delete: (id) => remove.run(id),
  };
}
