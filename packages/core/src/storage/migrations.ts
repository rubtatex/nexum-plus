export interface Migration {
  version: number;
  name: string;
  sql: string;
}

const rebuildCeilings = (owner: 'user' | 'token', owners: string) => `
      CREATE TABLE ${owner}_ceilings_new (
        owner_id TEXT NOT NULL REFERENCES ${owners} (id) ON DELETE CASCADE,
        device_id TEXT NOT NULL REFERENCES device_ids (id),
        capability TEXT NOT NULL,
        max REAL NOT NULL,
        capability_gone INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (owner_id, device_id, capability)
      ) STRICT, WITHOUT ROWID;
      INSERT INTO ${owner}_ceilings_new (owner_id, device_id, capability, max)
        SELECT owner_id, device_id, capability, max FROM ${owner}_ceilings;
      DROP TABLE ${owner}_ceilings;
      ALTER TABLE ${owner}_ceilings_new RENAME TO ${owner}_ceilings;`;

/**
 * Applied in order, each in its own transaction; the last applied version is SQLite's
 * `user_version`. Never edit a migration that has been released: add a new one.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'accounts',
    sql: `
      CREATE TABLE roles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL
      ) STRICT;

      CREATE TABLE role_permissions (
        role_id TEXT NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
        permission TEXT NOT NULL,
        PRIMARY KEY (role_id, permission)
      ) STRICT, WITHOUT ROWID;

      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL COLLATE NOCASE UNIQUE,
        display_name TEXT NOT NULL,
        role_id TEXT NOT NULL REFERENCES roles (id),
        password_hash TEXT NOT NULL,
        disabled INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      ) STRICT;

      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX sessions_user ON sessions (user_id);

      CREATE TABLE access_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER
      ) STRICT;
      CREATE INDEX access_tokens_user ON access_tokens (user_id);

      INSERT INTO roles (id, name) VALUES
        ('admin', 'Administrator'),
        ('controller', 'Controller'),
        ('viewer', 'Viewer');

      INSERT INTO role_permissions (role_id, permission) VALUES
        ('admin', 'users.manage'),
        ('admin', 'system.view'),
        ('admin', 'system.manage'),
        ('admin', 'devices.view'),
        ('admin', 'devices.control'),
        ('admin', 'devices.configure'),
        ('admin', 'integrations.manage'),
        ('admin', 'automations.manage'),
        ('admin', 'dashboards.edit'),
        ('admin', 'safety.stop'),
        ('controller', 'system.view'),
        ('controller', 'devices.view'),
        ('controller', 'devices.control'),
        ('controller', 'automations.manage'),
        ('controller', 'dashboards.edit'),
        ('controller', 'safety.stop'),
        ('viewer', 'system.view'),
        ('viewer', 'devices.view'),
        ('viewer', 'safety.stop');
    `,
  },
  {
    version: 2,
    name: 'devices',
    sql: `
      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) STRICT, WITHOUT ROWID;

      CREATE TABLE enabled_integrations (
        id TEXT PRIMARY KEY
      ) STRICT, WITHOUT ROWID;

      CREATE TABLE entries (
        id TEXT PRIMARY KEY,
        integration_id TEXT NOT NULL,
        title TEXT NOT NULL,
        unique_id TEXT,
        data TEXT NOT NULL,
        discovered TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (integration_id, unique_id)
      ) STRICT;

      -- Ids stay here once the device is removed: an id never designates another device.
      CREATE TABLE device_ids (
        id TEXT PRIMARY KEY,
        integration_id TEXT NOT NULL,
        device_key TEXT NOT NULL
      ) STRICT, WITHOUT ROWID;

      CREATE TABLE devices (
        id TEXT PRIMARY KEY REFERENCES device_ids (id),
        entry_id TEXT NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
        integration_id TEXT NOT NULL,
        device_key TEXT NOT NULL,
        name TEXT NOT NULL,
        descriptor TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (integration_id, device_key)
      ) STRICT;
      CREATE INDEX devices_entry ON devices (entry_id);

      CREATE TABLE device_limits (
        device_id TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
        capability TEXT NOT NULL,
        max REAL,
        max_rise REAL,
        PRIMARY KEY (device_id, capability)
      ) STRICT, WITHOUT ROWID;

      CREATE TABLE ignored_discoveries (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        name TEXT NOT NULL,
        ignored_at INTEGER NOT NULL
      ) STRICT, WITHOUT ROWID;
    `,
  },
  {
    version: 3,
    name: 'stop settings',
    sql: `
      CREATE TABLE kept_at_stop (
        device_id TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
        capability TEXT NOT NULL,
        PRIMARY KEY (device_id, capability)
      ) STRICT, WITHOUT ROWID;
    `,
  },
  {
    version: 4,
    name: 'adjustments',
    sql: `
      -- safe_value is JSON: 'null' leaves the capability as it is, NULL is what the integration declares.
      CREATE TABLE device_adjustments (
        device_id TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
        capability TEXT NOT NULL,
        safe_value TEXT,
        sensitivity TEXT,
        PRIMARY KEY (device_id, capability)
      ) STRICT, WITHOUT ROWID;
    `,
  },
  {
    version: 5,
    name: 'custom roles and restrictions',
    sql: `
      -- Provided roles cannot be edited, so that a migration like this one can grant them new permissions.
      ALTER TABLE roles ADD COLUMN provided INTEGER NOT NULL DEFAULT 0;
      UPDATE roles SET provided = 1 WHERE id IN ('admin', 'controller', 'viewer');
      INSERT OR IGNORE INTO role_permissions (role_id, permission) VALUES
        ('admin', 'safety.release'),
        ('controller', 'safety.release');

      -- only_devices tells "none" from "all" once every listed device is gone.
      ALTER TABLE users ADD COLUMN only_devices INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE users ADD COLUMN max_sensitivity TEXT;
      ALTER TABLE users ADD COLUMN expires_at INTEGER;
      CREATE TABLE user_devices (
        owner_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        device_id TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
        PRIMARY KEY (owner_id, device_id)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE user_ceilings (
        owner_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        device_id TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
        capability TEXT NOT NULL,
        max REAL NOT NULL,
        PRIMARY KEY (owner_id, device_id, capability)
      ) STRICT, WITHOUT ROWID;

      -- permissions is a JSON list; NULL, for tokens made before this version, is all those of the owner.
      ALTER TABLE access_tokens ADD COLUMN permissions TEXT;
      ALTER TABLE access_tokens ADD COLUMN only_devices INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE access_tokens ADD COLUMN max_sensitivity TEXT;
      ALTER TABLE access_tokens ADD COLUMN expires_at INTEGER;
      CREATE TABLE token_devices (
        owner_id TEXT NOT NULL REFERENCES access_tokens (id) ON DELETE CASCADE,
        device_id TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
        PRIMARY KEY (owner_id, device_id)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE token_ceilings (
        owner_id TEXT NOT NULL REFERENCES access_tokens (id) ON DELETE CASCADE,
        device_id TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
        capability TEXT NOT NULL,
        max REAL NOT NULL,
        PRIMARY KEY (owner_id, device_id, capability)
      ) STRICT, WITHOUT ROWID;
    `,
  },
  {
    version: 6,
    name: 'dormant ceilings',
    sql: `
      -- They outlive the device and the capability they name: device_ids keeps an id for good, for the same device.
      -- capability_gone: the last description of the device does not have it as a number.
${rebuildCeilings('user', 'users')}
${rebuildCeilings('token', 'access_tokens')}
    `,
  },
  {
    version: 7,
    name: 'dashboards',
    sql: `
      -- sections is JSON; NULL is the automatic layout. only_roles tells "nobody" from "everyone" once every role is gone.
      CREATE TABLE dashboards (
        id TEXT PRIMARY KEY,
        name TEXT,
        icon TEXT,
        position INTEGER NOT NULL,
        only_roles INTEGER NOT NULL DEFAULT 0,
        sections TEXT
      ) STRICT;
      CREATE TABLE dashboard_roles (
        dashboard_id TEXT NOT NULL REFERENCES dashboards (id) ON DELETE CASCADE,
        role_id TEXT NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
        PRIMARY KEY (dashboard_id, role_id)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE opening_dashboards (
        user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
        dashboard_id TEXT NOT NULL REFERENCES dashboards (id) ON DELETE CASCADE
      ) STRICT, WITHOUT ROWID;

      -- There is always one. Without a name, so that each client says it in its language.
      INSERT INTO dashboards (id, position) VALUES ('home', 0);
    `,
  },
  {
    version: 8,
    name: 'automations',
    sql: `
      INSERT OR IGNORE INTO role_permissions (role_id, permission) VALUES
        ('admin', 'automations.start'),
        ('controller', 'automations.start');

      -- The owner is no foreign key: once gone, nobody else may take their place, least of all the account of a
      -- revoked token. Names are what is left to show. only_roles tells "nobody" from "everyone", as for dashboards.
      CREATE TABLE automations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        icon TEXT,
        enabled INTEGER NOT NULL,
        only_roles INTEGER NOT NULL DEFAULT 0,
        owner_user_id TEXT NOT NULL,
        owner_user_name TEXT NOT NULL,
        owner_token_id TEXT,
        owner_token_name TEXT,
        content TEXT NOT NULL,
        saved_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE automation_roles (
        automation_id TEXT NOT NULL REFERENCES automations (id) ON DELETE CASCADE,
        role_id TEXT NOT NULL REFERENCES roles (id) ON DELETE CASCADE,
        PRIMARY KEY (automation_id, role_id)
      ) STRICT, WITHOUT ROWID;
    `,
  },
  {
    version: 9,
    name: 'store',
    sql: `
      INSERT OR IGNORE INTO role_permissions (role_id, permission) VALUES ('admin', 'integrations.install');

      -- current and previous are JSON. current is NULL once it is removed: its entries stay, and where it came from is
      -- told to whoever installs something under the same id.
      CREATE TABLE community_integrations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        repository TEXT NOT NULL,
        current TEXT,
        previous TEXT
      ) STRICT, WITHOUT ROWID;
    `,
  },
  {
    version: 10,
    name: 'log and history',
    // What they keep is in a file of its own: see history/history-file.ts.
    sql: `
      INSERT OR IGNORE INTO role_permissions (role_id, permission) VALUES
        ('admin', 'history.view'),
        ('admin', 'history.manage');
    `,
  },
  {
    version: 11,
    name: 'updates of the server',
    sql: `
      INSERT OR IGNORE INTO role_permissions (role_id, permission) VALUES ('admin', 'system.update');
    `,
  },
  {
    version: 12,
    name: 'audio outputs',
    // Voices kept the output of the server they spoke on: it becomes the choice of their device. Those that used the default
    // one follow the default of the server, which is the same at first.
    sql: `
      CREATE TABLE audio_clients (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      ) STRICT, WITHOUT ROWID;

      -- targets is a JSON array. Without a row, a device is heard where the server is by default.
      CREATE TABLE device_audio (
        device_id TEXT PRIMARY KEY REFERENCES devices (id) ON DELETE CASCADE,
        targets TEXT NOT NULL
      ) STRICT, WITHOUT ROWID;

      INSERT INTO device_audio (device_id, targets)
        SELECT devices.id, json_array('server:' || json_extract(entries.data, '$.output'))
        FROM devices JOIN entries ON entries.id = devices.entry_id
        WHERE entries.integration_id = 'voices'
          AND json_type(entries.data, '$.output') = 'text'
          AND json_extract(entries.data, '$.output') <> 'default';
      UPDATE entries SET data = json_remove(data, '$.output') WHERE integration_id = 'voices';
    `,
  },
  {
    version: 13,
    name: 'kinds of access tokens',
    // The MCP endpoint used to take any token: those made for it have to be made again. NULL permissions, all those of the
    // owner, become the list of what the owner holds now, without what only a session may do.
    sql: `
      ALTER TABLE access_tokens ADD COLUMN kind TEXT NOT NULL DEFAULT 'api' CHECK (kind IN ('api', 'mcp'));
      UPDATE access_tokens SET permissions = (
        SELECT json_group_array(held.permission)
        FROM users JOIN role_permissions AS held ON held.role_id = users.role_id
        WHERE users.id = access_tokens.user_id
          AND held.permission NOT IN ('users.manage', 'integrations.install', 'system.update', 'history.manage')
      ) WHERE permissions IS NULL;
    `,
  },
  {
    version: 14,
    name: 'blueprints',
    // An automation made from one names it in its content: the server answers for that link, as for the devices named there.
    sql: `
      CREATE TABLE blueprints (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('automation', 'actions')),
        name TEXT NOT NULL,
        content TEXT NOT NULL,
        source TEXT,
        hash TEXT NOT NULL,
        saved_by_user_id TEXT NOT NULL,
        saved_by_user_name TEXT NOT NULL,
        saved_by_token_id TEXT,
        saved_by_token_name TEXT,
        saved_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      ) STRICT;
    `,
  },
];

/** Of the database this version writes, and the latest it can read. */
export const DATABASE_FORMAT = MIGRATIONS.at(-1)!.version;
