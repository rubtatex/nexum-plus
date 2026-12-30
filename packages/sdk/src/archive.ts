/**
 * What the archive of a community integration may hold. The same rules are used to make one and, by the server,
 * to accept one.
 */
export const ARCHIVE_LIMITS = {
  /** Compressed, in bytes. */
  archiveBytes: 20 * 1024 * 1024,
  /** Unpacked, the headers of the archive included. */
  unpackedBytes: 60 * 1024 * 1024,
  fileBytes: 20 * 1024 * 1024,
  /** Files and folders. */
  entries: 500,
  pathLength: 200,
  manifestBytes: 64 * 1024,
} as const;

/**
 * `1.4.0` or `1.4.0-beta.2`. Lower case and without build metadata, so that it means the same as a tag, as the
 * name of a file and as the name of a folder.
 */
export const VERSION_PATTERN = '(?:0|[1-9][0-9]{0,5})(?:\\.(?:0|[1-9][0-9]{0,5})){2}(?:-[0-9a-z-]+(?:\\.[0-9a-z-]+)*)?';
const VERSION = new RegExp(`^${VERSION_PATTERN}$`);
const VERSION_MAX_LENGTH = 40;

export function isVersion(text: string): boolean {
  return text.length <= VERSION_MAX_LENGTH && VERSION.test(text);
}

const INTEGRATION_ID = /^[a-z][a-z0-9_]{0,63}$/;
const ARCHIVE_NAME = new RegExp(`^nexum-([a-z][a-z0-9_]{0,63})-(${VERSION_PATTERN})\\.tar\\.gz$`);

/** The name a release must give the archive. */
export function toArchiveName(id: string, version: string): string {
  return `nexum-${id}-${version}.tar.gz`;
}

/** Undefined when it is not the name of an archive. */
export function parseArchiveName(name: string): { id: string; version: string } | undefined {
  const [, id, version] = ARCHIVE_NAME.exec(name) ?? [];
  return id && version && isVersion(version) ? { id, version } : undefined;
}

/** An id that can be used for a folder on every system. */
export function isUsableId(id: string): boolean {
  return INTEGRATION_ID.test(id) && explainBadPath(id) === undefined;
}

const SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
/** Names that Windows gives to devices, whatever follows the first dot. */
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;

/**
 * Why a path cannot be used, or undefined. Few characters are allowed: this leaves no way to write a parent
 * folder, an absolute path, a drive, another separator, a hidden file, or one name in two ways.
 */
export function explainBadPath(path: string): string | undefined {
  if (path.length > ARCHIVE_LIMITS.pathLength) return 'its path is too long';
  for (const segment of path.split('/')) {
    if (!SEGMENT.test(segment) || segment.endsWith('.')) return 'its path is not allowed';
    if (RESERVED.test(segment)) return 'Windows reserves this name';
  }
  return undefined;
}

const ROOT_FILES = /^(manifest\.json|(README|LICENSE|LICENCE|COPYING|NOTICE|THIRD-PARTY-NOTICES|CHANGELOG)(\.[A-Za-z]+)*)$/;
const TRANSLATION = /^translations\/[a-z]{2}\.json$/;
const NATIVE = /\.(node|so|dll|dylib|exe)$/i;

/** Why a file has no place in an archive, or undefined. Its path must be acceptable. */
export function explainUnexpectedFile(path: string): string | undefined {
  if (NATIVE.test(path)) return 'compiled code is not accepted';
  if (ROOT_FILES.test(path) || TRANSLATION.test(path) || /^(dist|cards)\//.test(path)) return undefined;
  return 'only the manifest, dist/, translations/<language>.json, cards/ and the usual notices are accepted';
}

const BLOCK = 512;

export interface TarEntry {
  path: string;
  content?: Uint8Array;
  /** `0` for a file, the default, and `5` for a folder. Others are for tests: the server refuses them. */
  type?: string;
  linkName?: string;
  /** Whether a file may be run as a program. */
  isExecutable?: boolean;
}

/**
 * Writes a tar (ustar) without checking what it is given. The same entries always give the same bytes: no date,
 * no owner.
 */
export function createTar(entries: readonly TarEntry[]): Buffer {
  const parts: Buffer[] = [];
  for (const { path, content = new Uint8Array(), type = '0', linkName = '', isExecutable = false } of entries) {
    const header = Buffer.alloc(BLOCK);
    const { prefix, name } = splitPath(path);
    header.write(name, 0, 100, 'latin1');
    header.write(type === '5' || isExecutable ? '0000755' : '0000644', 100, 'latin1');
    header.write('0000000', 108, 'latin1');
    header.write('0000000', 116, 'latin1');
    header.write(content.length.toString(8).padStart(11, '0'), 124, 'latin1');
    header.write('00000000000', 136, 'latin1');
    header.write('        ', 148, 'latin1');
    header.write(type, 156, 1, 'latin1');
    header.write(linkName, 157, 100, 'latin1');
    header.write('ustar\u000000', 257, 'latin1');
    header.write(prefix, 345, 155, 'latin1');
    const sum = header.reduce((total, byte) => total + byte, 0);
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
    parts.push(header, Buffer.from(content), Buffer.alloc((BLOCK - (content.length % BLOCK)) % BLOCK));
  }
  parts.push(Buffer.alloc(2 * BLOCK));
  return Buffer.concat(parts);
}

/** A long path is cut at a separator, in two fields of 155 and 100 characters. */
function splitPath(path: string): { prefix: string; name: string } {
  if (path.length <= 100) return { prefix: '', name: path };
  const cut = path.indexOf('/', path.length - 101);
  if (cut < 1 || cut > 155) throw new Error(`"${path}" is too long for an archive`);
  return { prefix: path.slice(0, cut), name: path.slice(cut + 1) };
}
