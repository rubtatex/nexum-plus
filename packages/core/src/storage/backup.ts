import { closeSync, fsyncSync, openSync } from 'node:fs';
import { backup, DatabaseSync } from 'node:sqlite';

/** Copies a database in use to a new file, which then needs no other beside it. Checked, and written to the disk for good. */
export async function backUp(db: DatabaseSync, path: string): Promise<void> {
  await backup(db, path);
  const copy = new DatabaseSync(path);
  try {
    // The copy says it is in WAL mode, as the original: its content would then be in two files.
    copy.exec('PRAGMA journal_mode = DELETE');
    const [result] = Object.values(copy.prepare('PRAGMA quick_check(1)').get() ?? {});
    if (result !== 'ok') throw new Error(`The copy of the database is damaged: ${String(result)}`);
  } finally {
    copy.close();
  }
  const file = openSync(path, 'r+');
  try {
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

/** Brings a copy in line with what must not come back with it. */
export function amendBackup(path: string, change: { settings?: Record<string, unknown>; keptSessions?: readonly string[] }): void {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; BEGIN IMMEDIATE');
    const write = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
    for (const [key, value] of Object.entries(change.settings ?? {})) write.run(key, JSON.stringify(value));
    if (change.keptSessions) {
      db.prepare('DELETE FROM sessions WHERE id NOT IN (SELECT value FROM json_each(?))').run(JSON.stringify(change.keptSessions));
    }
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

export function listSessionsIn(path: string): string[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare('SELECT id FROM sessions').all().map(({ id }) => String(id));
  } finally {
    db.close();
  }
}
