import { DatabaseSync } from 'node:sqlite';
import { COMPARED, type Difference, type Differences } from './storage.ts';

type Row = Record<string, unknown>;

interface Kind {
  table: string;
  name: string;
  /** Columns that change by themselves, or that nobody chose. */
  ignored?: readonly string[];
  where?: string;
  /** What belongs to each: a table and the column that names its owner. */
  parts?: readonly (readonly [table: string, owner: string])[];
}

const KINDS: Record<(typeof COMPARED)[number], Kind> = {
  devices: {
    table: 'devices',
    name: 'name',
    ignored: ['descriptor', 'created_at'],
    parts: [['device_limits', 'device_id'], ['device_adjustments', 'device_id'], ['kept_at_stop', 'device_id'], ['device_audio', 'device_id']],
  },
  automations: { table: 'automations', name: 'name', ignored: ['saved_at', 'created_at', 'owner_user_name'], parts: [['automation_roles', 'automation_id']] },
  blueprints: { table: 'blueprints', name: 'name', ignored: ['saved_at', 'created_at', 'saved_by_user_id', 'saved_by_user_name', 'saved_by_token_id', 'saved_by_token_name'] },
  dashboards: { table: 'dashboards', name: 'name', parts: [['dashboard_roles', 'dashboard_id']] },
  integrations: { table: 'community_integrations', name: 'name', ignored: ['previous'], where: 'current IS NOT NULL' },
  entries: { table: 'entries', name: 'title', ignored: ['discovered', 'created_at'] },
  accounts: { table: 'users', name: 'display_name', parts: [['user_devices', 'owner_id'], ['user_ceilings', 'owner_id']] },
  // Those that come with the server follow its version.
  roles: { table: 'roles', name: 'name', where: 'provided = 0', parts: [['role_permissions', 'role_id']] },
  tokens: { table: 'access_tokens', name: 'name', ignored: ['last_used_at'], parts: [['token_devices', 'owner_id'], ['token_ceilings', 'owner_id']] },
};

/** Settings someone chose. The others are what the server remembers for itself. */
const CHOSEN_SETTINGS = ['installation-name', 'history', 'store-automatic-check', 'update-automatic-check', 'audio-default'];
const CHOICES = ['enabled_integrations', 'opening_dashboards', 'ignored_discoveries'];

/** Compares with a copy that may be of an earlier format: only what both have counts. */
export function compare(db: DatabaseSync, path: string): Differences {
  const other = new DatabaseSync(path, { readOnly: true });
  try {
    const kinds = COMPARED.map((kind) => [kind, compareKind(db, other, KINDS[kind])] as const);
    const chosen = `WHERE key IN (${CHOSEN_SETTINGS.map((key) => `'${key}'`).join(', ')})`;
    const settings =
      !isSame(db, other, 'settings', chosen) || CHOICES.some((table) => !isSame(db, other, table));
    return { ...(Object.fromEntries(kinds) as Record<(typeof COMPARED)[number], Difference>), settings };
  } finally {
    other.close();
  }
}

function compareKind(now: DatabaseSync, before: DatabaseSync, { table, name, ignored = [], where, parts = [] }: Kind): Difference {
  const read = (db: DatabaseSync): Map<string, { name: string; content: string }> => {
    const columns = commonColumns(now, before, table).filter((column) => !ignored.includes(column));
    const rows = readRows(db, table, columns, where ? `WHERE ${where}` : '');
    const owned = parts.map(([part, owner]) => {
      const groups = new Map<string, Row[]>();
      for (const row of readRows(db, part, commonColumns(now, before, part))) {
        const id = String(row[owner]);
        groups.set(id, [...(groups.get(id) ?? []), row]);
      }
      return groups;
    });
    return new Map(
      rows.map((row) => {
        const id = String(row.id);
        return [id, { name: typeof row[name] === 'string' ? row[name] : id, content: JSON.stringify([row, ...owned.map((groups) => groups.get(id) ?? [])]) }];
      }),
    );
  };
  const [mine, theirs] = [read(now), read(before)];
  const difference: Difference = { added: [], changed: [], removed: [] };
  for (const [id, { name, content }] of mine) {
    const other = theirs.get(id);
    if (!other) difference.added.push(name);
    else if (other.content !== content) difference.changed.push(name);
  }
  for (const [id, { name }] of theirs) if (!mine.has(id)) difference.removed.push(name);
  return difference;
}

function isSame(now: DatabaseSync, before: DatabaseSync, table: string, where = ''): boolean {
  const columns = commonColumns(now, before, table);
  return JSON.stringify(readRows(now, table, columns, where)) === JSON.stringify(readRows(before, table, columns, where));
}

/** None when one of them does not have this table. */
function commonColumns(one: DatabaseSync, other: DatabaseSync, table: string): string[] {
  const list = (db: DatabaseSync) => db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map((row) => String(row.name));
  const theirs = new Set(list(other));
  return list(one).filter((column) => theirs.has(column));
}

function readRows(db: DatabaseSync, table: string, columns: readonly string[], where = ''): Row[] {
  if (columns.length === 0) return [];
  const names = columns.map((column) => `"${column}"`).join(', ');
  return db.prepare(`SELECT ${names} FROM "${table}" ${where} ORDER BY ${names}`).all();
}
