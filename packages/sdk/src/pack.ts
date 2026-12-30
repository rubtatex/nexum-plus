import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  ARCHIVE_LIMITS,
  createTar,
  explainBadPath,
  explainUnexpectedFile,
  isUsableId,
  isVersion,
  toArchiveName,
  type TarEntry,
} from './archive.ts';
import { SDK_API_VERSION, type IntegrationManifest } from './manifest.ts';

export * from './archive.ts';

export interface PackedIntegration {
  id: string;
  version: string;
  /** What the file must be called in the release. */
  fileName: string;
  /** What the tag of the release should be. */
  tag: string;
  archive: Buffer;
  /** Hexadecimal. */
  sha256: string;
  files: string[];
  /** What will probably not work once installed. */
  warnings: string[];
}

/** Only of use while developing. */
const LEFT_OUT = /\.(map|d\.ts|ts|tsbuildinfo)$/;

/**
 * Makes the archive of a community integration from its folder, already built: `manifest.json`, `dist/index.js`, and
 * `translations/`, `cards/`, the readme and the licence if there are any. Throws when the server would refuse it.
 */
export async function packIntegration(folder: string): Promise<PackedIntegration> {
  const entries: TarEntry[] = [];
  for (const name of (await readdir(folder)).sort()) {
    const isFolder = (await lstat(join(folder, name))).isDirectory();
    if (isFolder ? !['dist', 'translations', 'cards'].includes(name) : explainUnexpectedFile(name)) continue;
    await collect(folder, name, entries);
  }
  const find = (path: string) => entries.find((entry) => entry.path === path)?.content;
  const manifestFile = find('manifest.json');
  const code = find('dist/index.js');
  if (!manifestFile) throw new Error('manifest.json is missing');
  if (!code?.length) throw new Error('dist/index.js is missing: build the integration first');
  if (manifestFile.length > ARCHIVE_LIMITS.manifestBytes) throw new Error('manifest.json is too large');

  const manifest = JSON.parse(Buffer.from(manifestFile).toString('utf8')) as Partial<IntegrationManifest>;
  const { id = '', version = '', apiVersion, cards = [] } = manifest;
  if (!isUsableId(id)) throw new Error(`"${id}" cannot be the id of an integration`);
  if (!isVersion(version)) throw new Error(`"${version}" is not a version such as 1.4.0 or 1.4.0-beta.2`);
  if (apiVersion !== SDK_API_VERSION) throw new Error(`apiVersion must be ${SDK_API_VERSION}`);
  for (const { module } of cards) if (!find(module)) throw new Error(`The file of a card is missing: ${module}`);
  if (entries.length > ARCHIVE_LIMITS.entries) throw new Error(`More than ${ARCHIVE_LIMITS.entries} files`);

  const tar = createTar(entries);
  const archive = gzipSync(tar, { level: 9 });
  if (tar.length > ARCHIVE_LIMITS.unpackedBytes || archive.length > ARCHIVE_LIMITS.archiveBytes) {
    throw new Error('The archive is too large');
  }
  return {
    id,
    version,
    fileName: toArchiveName(id, version),
    tag: `v${version}`,
    archive,
    sha256: createHash('sha256').update(archive).digest('hex'),
    files: entries.map(({ path }) => path),
    warnings: findMissingPackages(Buffer.from(code).toString('utf8')).map(
      (name) => `dist/index.js seems to import "${name}", which the server does not have: bundle it`,
    ),
  };
}

async function collect(folder: string, path: string, entries: TarEntry[]): Promise<void> {
  const problem = explainBadPath(path);
  if (problem) throw new Error(`${path}: ${problem}`);
  const file = join(folder, path);
  const info = await lstat(file);
  if (info.isDirectory()) {
    for (const name of (await readdir(file)).sort()) await collect(folder, `${path}/${name}`, entries);
    return;
  }
  if (LEFT_OUT.test(path)) return;
  if (!info.isFile()) throw new Error(`${path}: only files and folders are accepted`);
  if (info.size > ARCHIVE_LIMITS.fileBytes) throw new Error(`${path}: too large`);
  const unexpected = explainUnexpectedFile(path);
  if (unexpected) throw new Error(`${path}: ${unexpected}`);
  entries.push({ path, content: await readFile(file) });
}

const IMPORTED = /\b(?:from|import)\s*\(?\s*["']((?:@[a-z0-9-~][\w.~-]*\/)?[a-z0-9-~][\w.~-]*(?:\/[\w./-]*)?)["']/g;

/** A guess from the text of the code: a word after "from" in a sentence is taken for an import too. */
function findMissingPackages(code: string): string[] {
  const names = [...code.matchAll(IMPORTED)].map(([, name]) => name!);
  return [...new Set(names)].filter((name) => !isBuiltin(name));
}
