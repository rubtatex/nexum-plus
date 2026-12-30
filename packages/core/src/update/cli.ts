import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { isVersion } from '@nexumplus/sdk/pack';
import { backUp } from '../storage/backup.ts';
import { compareVersions } from '../store/versions.ts';
import { Backups } from './backups.ts';
import { writeChange, writeWhole } from './installation.ts';

/**
 * For the installer, while the server is stopped: `cli.js <version there now> <later version>`. Saves the data and leaves the same
 * mark as the server does when it updates itself, so that a version that does not work is undone the same way.
 */
const { positionals } = parseArgs({ allowPositionals: true });
const [from = '', to = ''] = positionals;
const { NEXUM_DATA_PATH: dataPath, NEXUM_VERSIONS_PATH: versionsPath } = process.env;

try {
  if (!isVersion(from) || !isVersion(to) || !dataPath || !versionsPath) throw new Error('usage: cli.js <version> <later version>');
  if (compareVersions(to, from) <= 0) throw new Error(`${to} is not later than ${from}`);
  const updatesPath = join(dataPath, 'updates');
  if (existsSync(join(updatesPath, 'pending'))) throw new Error('another change of version is not over: start the service, then try again');
  const database = join(dataPath, 'nexum.db');
  if (existsSync(database)) {
    mkdirSync(updatesPath, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(database);
    try {
      const backup = await new Backups(dataPath).make({ version: from, before: to, copy: (path) => backUp(db, path) });
      writeChange(updatesPath, { kind: 'update', from, to, backup: backup.name, restore: null, aside: null });
    } finally {
      db.close();
    }
  } else {
    // It never ran: there is nothing to save, nor to come back to.
    writeWhole(join(versionsPath, 'current'), `${to}\n`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
