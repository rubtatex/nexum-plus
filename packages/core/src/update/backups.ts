import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { copyFile, link, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isVersion } from '@nexumplus/sdk/pack';
import { flushFolder, writeWhole } from './installation.ts';

/** How many are kept, the one the previous version needs included. */
const KEPT = 3;
const PARTIAL = '.partial';

export interface Backup {
  /** Its folder. The number tells the order: the clock may have been wrong. */
  name: string;
  /** The version whose data it is, and the one that came after. */
  version: string;
  before: string;
  /** As the clock said. */
  at: number;
  /** Null when it was used: its file went back in its place. */
  database: string | null;
}

/**
 * `<data>/updates/backups/<number>-<version>/`: the main database, and the code of community integrations it names. The latter is
 * made of links to the same files, which never change: it takes no room. The history, which may hold 200 MiB, is not there.
 */
export class Backups {
  readonly path: string;
  readonly #integrationsPath: string;

  constructor(dataPath: string) {
    this.path = join(dataPath, 'updates', 'backups');
    this.#integrationsPath = join(dataPath, 'integrations');
  }

  /** `copy` writes the database to a new file. Nothing counts until the folder has its name. */
  async make({ version, before, copy }: { version: string; before: string; copy: (path: string) => Promise<void> }): Promise<Backup> {
    const partial = join(this.path, PARTIAL);
    rmSync(partial, { recursive: true, force: true });
    mkdirSync(partial, { recursive: true, mode: 0o700 });
    await copy(join(partial, 'nexum.db'));
    await this.#linkIntegrations(join(partial, 'integrations'));
    const at = Date.now();
    writeWhole(join(partial, 'backup.json'), JSON.stringify({ version, before, at }));
    const name = `${Math.max(0, ...this.list().map(numberOf)) + 1}-${version}`;
    renameSync(partial, join(this.path, name));
    flushFolder(this.path);
    return { name, version, before, at, database: join(this.path, name, 'nexum.db') };
  }

  /** From the latest. */
  list(): Backup[] {
    if (!existsSync(this.path)) return [];
    const backups = readdirSync(this.path).flatMap((name): Backup[] => {
      try {
        if (!/^[0-9]+-/.test(name)) return [];
        const { version, before, at } = JSON.parse(readFileSync(join(this.path, name, 'backup.json'), 'utf8')) as Backup;
        if (!isVersion(version) || !isVersion(before) || !Number.isFinite(at)) return [];
        const database = join(this.path, name, 'nexum.db');
        return [{ name, version, before, at, database: existsSync(database) ? database : null }];
      } catch {
        return [];
      }
    });
    return backups.sort((one, other) => numberOf(other) - numberOf(one));
  }

  /** The data `version` left when `before` took its place. */
  find(version: string, before: string): Backup | undefined {
    return this.list().find((backup) => backup.version === version && backup.before === before && backup.database !== null);
  }

  /** Keeps the latest, and the one named. */
  prune(needed: string | undefined): void {
    if (!existsSync(this.path)) return;
    const usable = this.list().filter(({ database }) => database !== null).map(({ name }) => name);
    const kept = new Set(needed ? [needed, ...usable.filter((name) => name !== needed).slice(0, KEPT - 1)] : usable.slice(0, KEPT));
    for (const name of readdirSync(this.path)) {
      if (!kept.has(name) && (name === PARTIAL || /^[0-9]+-/.test(name))) rmSync(join(this.path, name), { recursive: true, force: true });
    }
  }

  async #linkIntegrations(target: string): Promise<void> {
    if (!existsSync(this.#integrationsPath)) return;
    for (const id of readdirSync(this.#integrationsPath)) {
      const folder = join(this.#integrationsPath, id);
      if (id.startsWith('.') || !statSync(folder).isDirectory()) continue;
      for (const version of readdirSync(folder)) if (!version.endsWith('.new')) await linkFolder(join(folder, version), join(target, id, version));
    }
  }
}

/** The same files under other names; copies where the disk cannot do that. */
async function linkFolder(source: string, target: string): Promise<void> {
  await mkdir(target, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const [from, to] = [join(source, entry.name), join(target, entry.name)];
    if (entry.isDirectory()) await linkFolder(from, to);
    else if (entry.isFile()) await link(from, to).catch(() => copyFile(from, to));
  }
}

const numberOf = ({ name }: Pick<Backup, 'name'>): number => Number.parseInt(name, 10);
