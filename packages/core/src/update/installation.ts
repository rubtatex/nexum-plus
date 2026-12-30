import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { chmod, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isVersion } from '@nexumplus/sdk/pack';
import type { FastifyBaseLogger } from 'fastify';
import { LAYOUT, parseReleaseInfo, type ReleaseInfo } from './release-files.ts';

const INCOMING = '.incoming';

/**
 * A change of version that was decided and not yet settled: `updates/pending`, which the start script (`packaging/run`)
 * also reads and writes. Its existence is what decides: before, nothing happened; after, the script finishes or undoes it.
 */
export interface Change {
  kind: 'update' | 'return';
  from: string;
  to: string;
  /** The data as `from` left it: what comes back if `to` does not work. */
  backup: string;
  /** The data to begin with instead of the present one. */
  restore: string | null;
  /** The history cannot be read by `to`: it is put in the backup. */
  aside: 'history' | null;
  /** How many times `to` was started. */
  starts: number;
}

/** What became of the last change of version. */
export interface Outcome {
  /**
   * `done`; `undone`: it did not work and the version before is back; `failed`: it never began; `replaced`: the current version
   * was damaged and the one before was started instead.
   */
  result: 'done' | 'undone' | 'failed' | 'replaced';
  kind: Change['kind'];
  from: string;
  to: string | null;
  /**
   * `did_not_start`: it ended before it could confirm. `not_confirmed`: it did not answer in time. `files_missing`.
   * `not_applied`: the data could not be prepared. `backup_failed`: it could not be saved. `stop_timeout`: the server hung.
   */
  reason: string | null;
  /** What the version that failed said last. */
  message: string | null;
  /** `kept`: untouched; `restored`: as before the change; `lost`: the backup was missing. */
  data: 'kept' | 'restored' | 'lost';
  at: number;
}

/**
 * What `install.sh` made on this machine: `<versions>/<version>/`, one per version, and beside them two small files, `current`
 * and `previous`, that each name one. Texts rather than links: they can be replaced in one step on every file system.
 */
export class Installation {
  readonly versionsPath: string;
  /** `<data>/updates` */
  readonly updatesPath: string;
  readonly version: string;
  /** Of the folders and the start script in use, which only the installer changes. */
  readonly layout: number;
  readonly #log: FastifyBaseLogger;

  private constructor({ versionsPath, dataPath, version, layout, log }: InstallationOptions) {
    this.versionsPath = versionsPath;
    this.updatesPath = join(dataPath, 'updates');
    this.version = version;
    this.layout = layout ?? LAYOUT;
    this.#log = log;
  }

  /** Undefined for a server that was not started by the start script, from the version it is. */
  static find(options: InstallationOptions): Installation | undefined {
    const { versionsPath, programPath, version, log } = options;
    try {
      if (realpathSync(join(versionsPath, version)) !== realpathSync(programPath)) return undefined;
      accessSync(versionsPath, constants.W_OK);
      const installation = new Installation(options);
      if (installation.current !== version) return undefined;
      mkdirSync(installation.updatesPath, { recursive: true, mode: 0o700 });
      return installation;
    } catch (error) {
      log.warn({ err: error, versionsPath }, 'not a complete installation: this server will not update itself');
      return undefined;
    }
  }

  get current(): string | undefined {
    return this.#readPointer('current');
  }

  /** The version before this one, if it is still there. */
  get previous(): string | undefined {
    const version = this.#readPointer('previous');
    return version !== undefined && version !== this.version && this.readInfo(version) ? version : undefined;
  }

  setPrevious(version: string | null): void {
    if (version === null) rmSync(join(this.versionsPath, 'previous'), { force: true });
    else writeWhole(join(this.versionsPath, 'previous'), `${version}\n`);
  }

  pathOf(version: string): string {
    if (!isVersion(version)) throw new Error('Not a version');
    return join(this.versionsPath, version);
  }

  /** Undefined when this version is not there, or not whole. */
  readInfo(version: string): ReleaseInfo | undefined {
    const path = this.pathOf(version);
    try {
      const isWhole = ['bin/node', 'packages/core/dist/main.js'].every((file) => existsSync(join(path, file)));
      const info = parseReleaseInfo(readFileSync(join(path, 'release.json'), 'utf8'));
      return isWhole && info.version === version ? info : undefined;
    } catch {
      return undefined;
    }
  }

  // --- New versions

  async createIncoming(id: string): Promise<string> {
    const path = join(this.versionsPath, INCOMING, id);
    mkdirSync(join(path, 'content'), { recursive: true });
    return path;
  }

  /** Puts an unpacked version in its place. One that is there under the same number is not in use, and goes. */
  async place(unpacked: string, version: string): Promise<void> {
    if (version === this.version) throw new Error('This version is running');
    const target = this.pathOf(version);
    await chmod(join(unpacked, 'bin', 'node'), 0o755);
    await this.delete(target);
    for (let attempt = 1; ; attempt += 1) {
      try {
        await rename(unpacked, target);
        break;
      } catch (error) {
        // On Windows, an antivirus may still be reading it.
        const isHeld = ['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '');
        if (!isHeld || attempt === 5) throw error;
        await sleep(100 * attempt);
      }
    }
    flushFolder(this.versionsPath);
  }

  async delete(path: string): Promise<void> {
    await rm(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }

  /** What is left of an interruption, and versions nobody can return to. Never while a change is not settled. */
  async clean(): Promise<void> {
    if (existsSync(this.#markPath)) return;
    const kept = new Set([this.version, this.#readPointer('previous'), this.current]);
    for (const { name } of readdirSync(this.versionsPath, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
      if (kept.has(name) || !(isVersion(name) || name === INCOMING)) continue;
      await this.delete(join(this.versionsPath, name)).catch((error: unknown) => this.#log.warn({ err: error, name }, 'version not deleted'));
    }
  }

  // --- The change under way

  readChange(): Change | undefined {
    const { kind, from, to, backup, restore, aside, starts } = readFields(this.#markPath) ?? {};
    if ((kind !== 'update' && kind !== 'return') || !from || !to || !backup) return undefined;
    return { kind, from, to, backup, restore: restore || null, aside: aside === 'history' ? 'history' : null, starts: Number(starts) };
  }

  /** The one moment that counts: from here on, the start script takes over. */
  writeChange(change: Omit<Change, 'starts'>): void {
    writeChange(this.updatesPath, change);
  }

  settleChange(): void {
    rmSync(this.#markPath, { force: true });
    rmSync(this.#failurePath, { force: true });
    flushFolder(this.updatesPath);
  }

  /** What the start script had to do, told once: `forget` when it is kept elsewhere. */
  readOutcome(): { outcome: Outcome; forget: () => void } | undefined {
    const path = join(this.updatesPath, 'outcome');
    const fields = readFields(path);
    if (!fields) return undefined;
    const { result, kind, from = '', to, reason, data } = fields;
    const outcome: Outcome = {
      result: result === 'replaced' ? 'replaced' : 'undone',
      kind: kind === 'return' ? 'return' : 'update',
      from,
      to: to || null,
      reason: reason || null,
      message: readText(this.#failurePath)?.trim() || null,
      data: data === 'restored' || data === 'lost' ? data : 'kept',
      at: Date.now(),
    };
    return {
      outcome,
      forget: () => {
        rmSync(path, { force: true });
        rmSync(this.#failurePath, { force: true });
      },
    };
  }

  get #markPath(): string {
    return join(this.updatesPath, 'pending');
  }

  get #failurePath(): string {
    return join(this.updatesPath, 'failure');
  }

  #readPointer(name: 'current' | 'previous'): string | undefined {
    const version = readText(join(this.versionsPath, name))?.trim();
    return version !== undefined && isVersion(version) ? version : undefined;
  }
}

export interface InstallationOptions {
  versionsPath: string;
  dataPath: string;
  /** Where this server is running from. */
  programPath: string;
  version: string;
  layout?: number | undefined;
  log: FastifyBaseLogger;
}

export function writeChange(updatesPath: string, { kind, from, to, backup, restore, aside }: Omit<Change, 'starts'>): void {
  for (const name of ['failure', 'outcome']) rmSync(join(updatesPath, name), { force: true });
  const fields = { kind, from, to, backup, restore: restore ?? '', aside: aside ?? '', starts: '0', reason: '' };
  writeFields(join(updatesPath, 'pending'), fields);
}

/** For the version that comes back to tell why this one could not start. Nothing when no change is under way. */
export function noteFailedStart(dataPath: string, error: unknown): void {
  const folder = join(dataPath, 'updates');
  try {
    if (!existsSync(join(folder, 'pending'))) return;
    const message = error instanceof Error ? error.message : String(error);
    writeFileSync(join(folder, 'failure'), message.slice(0, 1_000), { mode: 0o600 });
  } catch {
    // It is in the journal in any case.
  }
}

/** Replaces a file in one step, once its content is on the disk: a power failure leaves the former or the new one. */
export function writeWhole(path: string, content: string): void {
  const beside = `${path}.new`;
  const file = openSync(beside, 'w', 0o600);
  try {
    writeFileSync(file, content);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(beside, path);
  flushFolder(join(path, '..'));
}

/** Makes sure what was just renamed or removed in there stays so. */
export function flushFolder(path: string): void {
  // Windows, where this only runs for development, has nothing of the kind.
  if (process.platform === 'win32') return;
  const folder = openSync(path, 'r');
  try {
    fsyncSync(folder);
  } finally {
    closeSync(folder);
  }
}

/** `key=value` lines, which the start script can read without running anything of them. */
export function readFields(path: string): Partial<Record<string, string>> | undefined {
  const text = readText(path);
  if (text === undefined) return undefined;
  return Object.fromEntries(
    text.split(/\r?\n/).flatMap((line) => {
      const equals = line.indexOf('=');
      return equals > 0 ? [[line.slice(0, equals), line.slice(equals + 1)]] : [];
    }),
  );
}

export function writeFields(path: string, fields: Record<string, string>): void {
  writeWhole(path, Object.entries(fields).map(([key, value]) => `${key}=${value}\n`).join(''));
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}
