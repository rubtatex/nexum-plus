import { createReadStream } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { join, relative, isAbsolute } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { ARCHIVE_LIMITS, explainBadPath, explainUnexpectedFile } from '@nexumplus/sdk/pack';
import { ApiError } from '../api/errors.ts';

const BLOCK = 512;
const EMPTY = Buffer.alloc(0);
const FILES_AT_ONCE = 8;
/** What an entry that is neither a file nor a folder is called in an error. */
const REFUSED_TYPES: Partial<Record<string, string>> = {
  '1': 'a hard link',
  '2': 'a symbolic link',
  '3': 'a device',
  '4': 'a device',
  '6': 'a pipe',
  g: 'an extended header: write it in the ustar format',
  x: 'an extended header: write it in the ustar format',
  L: 'a long name: write it in the ustar format',
  K: 'a long name: write it in the ustar format',
};

export interface UnpackLimits {
  unpackedBytes: number;
  fileBytes: number;
  entries: number;
}

/** What an archive may hold. */
export interface UnpackRules {
  limits: UnpackLimits;
  /** Why a path cannot be used at all, or undefined. It must leave no way out of the folder, and is said without the path. */
  explainBadPath: (path: string) => string | undefined;
  /** Why an acceptable path has no place in this archive, or undefined. */
  explainUnexpected: (path: string, isFile: boolean) => string | undefined;
}

export const INTEGRATION_RULES: UnpackRules = {
  limits: ARCHIVE_LIMITS,
  explainBadPath,
  explainUnexpected: (path, isFile) => (path === 'translations' && !isFile ? undefined : explainUnexpectedFile(isFile ? path : `${path}/x`)),
};

/**
 * Unpacks a `.tar.gz` made by anyone into an empty folder: an integration, unless other rules are given. A reader of our own because it has to accept as little as
 * possible: files and folders, with plain names, in the ustar format. Everything is counted while it is
 * read, so what is too large is given up at once. What was already written is for the caller to delete.
 */
export async function unpack(archive: string, folder: string, rules: UnpackRules = INTEGRATION_RULES): Promise<void> {
  const written: string[] = [];
  try {
    await pipeline(createReadStream(archive), createGunzip(), (source) =>
      readTar(new Bytes(source as AsyncIterable<Buffer>, rules.limits.unpackedBytes), folder, rules, written),
    );
  } catch (error) {
    if (String((error as NodeJS.ErrnoException).code).startsWith('Z_')) throw bad('it is not a complete gzip file');
    throw error;
  }
  // A power cut must not leave empty files behind a version said to be installed. At the end, as it is slow.
  while (written.length > 0) await Promise.all(written.splice(0, FILES_AT_ONCE).map(flush));
}

async function flush(path: string): Promise<void> {
  const file = await open(path, 'r+');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

async function readTar(bytes: Bytes, folder: string, rules: UnpackRules, written: string[]): Promise<void> {
  const { limits } = rules;
  /** By name in lower case: the name as it was first written, and what it is. */
  const known = new Map<string, { path: string; isFile: boolean; isListed: boolean }>();
  let count = 0;

  const note = (path: string, isFile: boolean, isListed: boolean): void => {
    const key = path.toLowerCase();
    const before = known.get(key);
    if (before && before.path !== path) throw bad(`"${before.path}" and "${path}" only differ by their case`);
    if (before && (isFile || before.isFile || (isListed && before.isListed))) throw bad(`"${path}" is there twice`);
    known.set(key, { path, isFile, isListed: isListed || (before?.isListed ?? false) });
  };

  for (;;) {
    const header = await bytes.take(BLOCK);
    if (header.every((byte) => byte === 0)) break;
    count += 1;
    if (count > limits.entries) throw tooLarge(`more than ${limits.entries} files and folders`);
    const { path, isFile, size } = parseHeader(header, rules);
    if (size > limits.fileBytes) throw tooLarge(`"${path}" is too large`);

    const parents = path.split('/').slice(0, -1);
    for (let depth = 1; depth <= parents.length; depth += 1) note(parents.slice(0, depth).join('/'), false, false);
    note(path, isFile, true);

    const target = join(folder, ...path.split('/'));
    // Cannot happen with the names that are accepted; nothing is written if it does.
    const inside = relative(folder, target);
    if (inside.startsWith('..') || isAbsolute(inside)) throw bad('it leads out of its folder');
    await mkdir(isFile ? join(target, '..') : target, { recursive: true });
    if (!isFile) continue;
    await writeFile(target, size, bytes);
    written.push(target);
  }
  // Two empty blocks end an archive, and nothing but zeros may fill the rest.
  if (!(await bytes.take(BLOCK)).every((byte) => byte === 0)) throw bad('it goes on after its end');
  for (let rest = await bytes.some(); rest.length > 0; rest = await bytes.some()) {
    if (!rest.every((byte) => byte === 0)) throw bad('it goes on after its end');
  }
}

async function writeFile(target: string, size: number, bytes: Bytes): Promise<void> {
  // Never over something that exists. The mode is ours: the one of the archive counts for nothing.
  const file = await open(target, 'wx', 0o600);
  try {
    let left = size;
    while (left > 0) {
      const chunk = await bytes.some(left);
      if (chunk.length === 0) throw bad('it is cut short');
      await file.writeFile(chunk);
      left -= chunk.length;
    }
  } finally {
    await file.close();
  }
  await bytes.take((BLOCK - (size % BLOCK)) % BLOCK);
}

function parseHeader(header: Buffer, { explainBadPath, explainUnexpected }: UnpackRules): { path: string; isFile: boolean; size: number } {
  const text = (start: number, length: number): string => {
    const field = header.subarray(start, start + length);
    const end = field.indexOf(0);
    return field.toString('latin1', 0, end < 0 ? length : end);
  };
  const number = (start: number, length: number): number => {
    const digits = /^ *([0-7]+)[ \0]*$/.exec(header.toString('latin1', start, start + length))?.[1];
    if (digits === undefined) throw bad('one of its headers is malformed');
    return Number.parseInt(digits, 8);
  };

  const sum = header.reduce((total, byte, index) => total + (index >= 148 && index < 156 ? 32 : byte), 0);
  if (number(148, 8) !== sum) throw bad('one of its headers is damaged');
  const magic = header.toString('latin1', 257, 265);
  const isPosix = magic === 'ustar\u000000';
  // What GNU tar writes by default is the same for short names.
  if (!isPosix && magic !== 'ustar  \0') throw bad('it is not in the ustar format');

  const prefix = isPosix ? text(345, 155) : '';
  const written = prefix ? `${prefix}/${text(0, 100)}` : text(0, 100);
  const type = text(156, 1) || '0';
  if (type !== '0' && type !== '5') {
    throw bad(`it holds ${REFUSED_TYPES[type] ?? 'something that is neither a file nor a folder'}`);
  }
  const isFile = type === '0';
  const path = isFile ? written : written.replace(/\/$/, '');
  // Said without the name, which is not fit to be shown.
  const badPath = explainBadPath(path);
  if (badPath) throw bad(`one of its files cannot be used: ${badPath}`);
  const unexpected = explainUnexpected(path, isFile);
  if (unexpected) throw bad(`"${path}" cannot be there: ${unexpected}`);
  const size = number(124, 12);
  if (text(157, 100) !== '' || (!isFile && size !== 0)) throw bad('one of its headers is malformed');
  return { path, isFile, size };
}

/** Bytes that come in pieces of any size, counted as they come. */
class Bytes {
  readonly #source: AsyncIterator<Buffer>;
  readonly #limit: number;
  #ready: Buffer = EMPTY;
  #total = 0;

  constructor(source: AsyncIterable<Buffer>, limit: number) {
    this.#source = source[Symbol.asyncIterator]();
    this.#limit = limit;
  }

  /** What there is, up to that many. Empty at the end. */
  async some(most = Number.POSITIVE_INFINITY): Promise<Buffer> {
    if (this.#ready.length === 0) {
      const next = await this.#source.next();
      if (next.done) return EMPTY;
      this.#ready = next.value;
      this.#total += next.value.length;
      if (this.#total > this.#limit) throw tooLarge('too much once unpacked');
    }
    const taken = this.#ready.subarray(0, most);
    this.#ready = this.#ready.subarray(taken.length);
    return taken;
  }

  /** Exactly that many. */
  async take(count: number): Promise<Buffer> {
    const parts: Buffer[] = [];
    for (let left = count; left > 0; ) {
      const part = await this.some(left);
      if (part.length === 0) throw bad('it is cut short');
      parts.push(part);
      left -= part.length;
    }
    return parts.length === 1 ? parts[0]! : Buffer.concat(parts);
  }
}

function bad(reason: string): ApiError {
  return new ApiError(422, 'bad_archive', `The archive cannot be used: ${reason}`);
}

function tooLarge(reason: string): ApiError {
  return new ApiError(422, 'too_large', `The archive cannot be used: ${reason}`);
}
