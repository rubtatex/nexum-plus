import { existsSync, lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { SDK_API_VERSION, type IntegrationManifest } from '@nexumplus/sdk';
import { ARCHIVE_LIMITS, isUsableId, isVersion } from '@nexumplus/sdk/pack';
import type { FastifyBaseLogger } from 'fastify';
import { ApiError } from '../api/errors.ts';
import { parseManifest, type InstalledIntegration } from '../integrations/manifests.ts';
import type { CommunityRecord, InstalledVersion } from '../storage/storage.ts';
import { isPlainText } from './texts.ts';

/** No integration can have this name. */
const TEMPORARY = '.tmp';

/** Why an installed version cannot be used. */
export interface Breakage {
  code: string;
  message: string;
}

/**
 * The code of community integrations: `<data>/integrations/<id>/<version>_<start of the SHA-256>/`. A folder never
 * changes once it is there. Its name tells its content, so other code under the same version number is another folder, thus
 * another module for Node, which keeps what it has imported.
 */
export class VersionsFolder {
  readonly path: string;
  readonly #log: FastifyBaseLogger;

  constructor(path: string, log: FastifyBaseLogger) {
    this.path = path;
    this.#log = log;
  }

  pathOf(id: string, version: Pick<InstalledVersion, 'version' | 'sha256'>): string {
    return join(this.path, id, toFolderName(version));
  }

  /** Reads what is installed at start, after having cleaned what an interruption may have left. */
  readAll(records: readonly CommunityRecord[], shipped: ReadonlySet<string>) {
    const installed = new Map<string, InstalledIntegration>();
    const broken = new Map<string, Breakage>();
    this.#clean(records);
    for (const { id, current } of records) {
      if (!current) continue;
      try {
        if (shipped.has(id)) throw new ApiError(409, 'reserved_id', 'This server now comes with an integration of this id');
        installed.set(id, this.read(id, current));
      } catch (error) {
        const { code, message } = toBreakage(error);
        this.#log.error({ err: error, integration: id, version: current.version }, 'community integration not loaded');
        broken.set(id, { code, message });
      }
    }
    return { installed, broken };
  }

  /** An installed version, checked again as if it had just come. */
  read(id: string, version: Pick<InstalledVersion, 'version' | 'sha256'>): InstalledIntegration {
    const path = this.pathOf(id, version);
    const manifest = readCommunityManifest(path);
    if (manifest.id !== id || manifest.version !== version.version) {
      throw new ApiError(422, 'bad_manifest', 'Its manifest is not the one that was installed');
    }
    return { manifest, path, community: { build: toBuild(version.sha256) } };
  }

  /** A new place to work in, deleted at the next start if it is still there. */
  async createTemporary(name: string): Promise<string> {
    const path = join(this.path, TEMPORARY, name);
    await mkdir(path, { recursive: true });
    return path;
  }

  /** Puts an unpacked version in its place. What was there under the same name had the same content. */
  async place(unpacked: string, id: string, version: Pick<InstalledVersion, 'version' | 'sha256'>): Promise<void> {
    await mkdir(join(this.path, id), { recursive: true });
    // Node reads the closest package file: this one makes every `.js` a module, whatever lies above the data folder.
    await writeFile(join(this.path, 'package.json'), '{ "type": "module", "private": true }\n');
    const target = this.pathOf(id, version);
    await this.delete(target);
    for (let attempt = 1; ; attempt += 1) {
      try {
        await rename(unpacked, target);
        return;
      } catch (error) {
        // On Windows, an antivirus may still be reading it.
        const isHeld = ['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '');
        if (!isHeld || attempt === 5) throw error;
        await sleep(100 * attempt);
      }
    }
  }

  async delete(path: string): Promise<void> {
    await rm(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }

  /** For what is no longer of any use: failing to delete it changes nothing, and the next start tries again. */
  async discard(path: string): Promise<void> {
    await this.delete(path).catch((error: unknown) => this.#log.warn({ err: error, path }, 'folder not deleted'));
  }

  #clean(records: readonly CommunityRecord[]): void {
    if (!existsSync(this.path)) return;
    const remove = (...parts: string[]) => {
      const path = join(this.path, ...parts);
      try {
        rmSync(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
      } catch (error) {
        this.#log.warn({ err: error, path }, 'folder not deleted');
      }
    };
    remove(TEMPORARY);
    for (const { id, current, previous } of records) {
      const kept = new Set([current, previous].flatMap((version) => (version ? [toFolderName(version)] : [])));
      if (!existsSync(join(this.path, id))) continue;
      for (const name of readdirSync(join(this.path, id))) if (!kept.has(name)) remove(id, name);
    }
    // Something put there by hand is neither loaded nor deleted.
    const known = new Set([...records.map(({ id }) => id), TEMPORARY, 'package.json']);
    const unknown = readdirSync(this.path).filter((name) => !known.has(name));
    if (unknown.length > 0) this.#log.warn({ folders: unknown }, 'ignored: not installed by the store');
  }
}

/** Reads an unpacked integration without importing anything of it. Whatever it says about being official is ignored. */
export function readCommunityManifest(path: string): IntegrationManifest {
  const file = join(path, 'manifest.json');
  if (!isFile(file) || !isFile(join(path, 'dist', 'index.js'))) {
    throw new ApiError(422, 'files_missing', 'manifest.json or dist/index.js is missing');
  }
  if (lstatSync(file).size > ARCHIVE_LIMITS.manifestBytes) throw badManifest('it is too large');
  let manifest: IntegrationManifest;
  try {
    manifest = { ...parseManifest(JSON.parse(readFileSync(file, 'utf8'))), official: false };
  } catch (error) {
    throw badManifest(error instanceof Error ? error.message : 'it cannot be read');
  }
  const { id, name, description, version, apiVersion, cards = [] } = manifest;
  if (!isUsableId(id)) throw badManifest('its id cannot be used');
  if (!isVersion(version)) throw badManifest('its version is not one such as 1.4.0 or 1.4.0-beta.2');
  if (![name, description ?? 'none', ...cards.map((card) => card.name)].every(isPlainText)) {
    throw badManifest('one of its texts has characters that cannot be shown');
  }
  if (apiVersion !== SDK_API_VERSION) {
    throw new ApiError(422, 'incompatible_sdk', `Written for version ${apiVersion} of the SDK; this server has ${SDK_API_VERSION}`);
  }
  return manifest;
}

export function toBreakage(error: unknown): Breakage {
  if (error instanceof ApiError) return { code: error.code, message: error.message };
  return { code: 'files_missing', message: 'Its files cannot be read' };
}

function toFolderName({ version, sha256 }: Pick<InstalledVersion, 'version' | 'sha256'>): string {
  return `${version}_${toBuild(sha256)}`;
}

function toBuild(sha256: string): string {
  return sha256.slice(0, 16);
}

/** Not a link to one. */
function isFile(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function badManifest(reason: string): ApiError {
  return new ApiError(422, 'bad_manifest', `Its manifest cannot be used: ${reason}`);
}
