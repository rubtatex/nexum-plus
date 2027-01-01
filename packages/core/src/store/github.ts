import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { ARCHIVE_LIMITS, isVersion, parseArchiveName } from '@nexumplus/sdk/pack';
import type { FastifyBaseLogger } from 'fastify';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { ApiError } from '../api/errors.ts';
import type { BlueprintPlace } from '../blueprints/address.ts';
import { VERSION } from '../version.ts';
import { toText, type Repository } from './repository.ts';

const DOWNLOAD_LIMITS = { maxBytes: ARCHIVE_LIMITS.archiveBytes, timeoutMs: 10 * 60_000 };
const INDEX_MAX_BYTES = 1024 * 1024;
const RELEASE_MAX_BYTES = 1024 * 1024;
/** All its files are in one answer. */
const GIST_MAX_BYTES = 1024 * 1024;
/** Without a single byte, for anything. */
const IDLE_TIMEOUT_MS = 20_000;
const DOCUMENT_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 3;
const SHORTEST_BACKOFF_MS = 60_000;
/** GitHub counts by the hour. A clock that is far off must not stop everything for years. */
const LONGEST_BACKOFF_MS = 2 * 3_600_000;

export interface GitHubAddresses {
  /** Without a slash at the end. */
  api: string;
  raw: string;
  web: string;
  /** Everywhere a request may go. */
  allows: (url: URL) => boolean;
}

const DOCUMENT_HOSTS = ['api.github.com', 'raw.githubusercontent.com', 'github.com'];
/** Where github.com sends whoever downloads a file of a release. */
const DOWNLOAD_HOSTS = ['release-assets.githubusercontent.com', 'objects.githubusercontent.com'];
const HOSTS = new Set([...DOCUMENT_HOSTS, ...DOWNLOAD_HOSTS]);

export const GITHUB: GitHubAddresses = {
  api: 'https://api.github.com',
  raw: 'https://raw.githubusercontent.com',
  web: 'https://github.com',
  allows: (url) =>
    url.protocol === 'https:' && HOSTS.has(url.hostname) && url.port === '' && url.username === '' && url.password === '',
};

/** For development: everything on one address of this machine, and nothing anywhere else. */
export function toLocalGitHub(origin: string): GitHubAddresses {
  return {
    api: `${origin}/api`,
    raw: `${origin}/raw`,
    web: `${origin}/web`,
    allows: (url) => url.origin === origin && url.username === '' && url.password === '',
  };
}

/** What is attached to a release. */
export interface ReleaseFile {
  fileName: string;
  /** In bytes. */
  size: number;
  /** SHA-256 in hexadecimal, when GitHub gives one. */
  digest: string | null;
}

/** A release as its repository gives it, whatever is attached to it. */
export interface PublishedRelease {
  tag: string;
  /** Null when GitHub does not say. */
  publishedAt: number | null;
  notes: string;
  files: ReleaseFile[];
}

/** The release of an integration, with its archive. */
export interface Release extends Omit<PublishedRelease, 'files'>, ReleaseFile {
  version: string;
  /** The id in the name of the archive. */
  id: string;
}

/** Undefined in `value`: the same as what `etag` stands for. */
export interface Answer<T> {
  value: T | undefined;
  etag: string | null;
}

const ReleaseSchema = Type.Object({
  tag_name: Type.String(),
  published_at: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  body: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  assets: Type.Array(
    Type.Object({
      name: Type.String(),
      size: Type.Integer({ minimum: 0 }),
      state: Type.Optional(Type.String()),
      digest: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    }),
  ),
});

const GistSchema = Type.Object({
  files: Type.Record(
    Type.String(),
    Type.Object({ filename: Type.String(), content: Type.Optional(Type.String()), truncated: Type.Optional(Type.Boolean()) }),
  ),
});

export interface GitHubOptions {
  addresses: GitHubAddresses;
  /** `owner/name/branch/file.json` of the list of integrations. */
  index: string;
  log: FastifyBaseLogger;
  /** Replaced by tests. */
  fetch?: typeof fetch;
  idleTimeoutMs?: number;
}

/**
 * The only way the store, blueprints and the updates of the server reach the outside: reading, over HTTPS, from the hosts of GitHub. Requests say
 * which program asks and nothing about this installation. Every address is made here from the coordinates of a
 * repository; the only one taken from an answer is where a download is redirected, among known hosts.
 */
export class GitHub {
  readonly #options: GitHubOptions;
  readonly #closing = new AbortController();
  #rateLimitedUntil: number | null = null;

  constructor(options: GitHubOptions) {
    this.#options = options;
  }

  /** When it will answer again; null while it does. */
  get rateLimitedUntil(): number | null {
    if (this.#rateLimitedUntil !== null && this.#rateLimitedUntil <= Date.now()) this.#rateLimitedUntil = null;
    return this.#rateLimitedUntil;
  }

  /** Ends what is under way, for good. */
  close(): void {
    this.#closing.abort();
  }

  async readIndex(etag: string | null): Promise<Answer<string>> {
    const { addresses, index } = this.#options;
    return this.#exchange(`${addresses.raw}/${index}`, { etag, maxBytes: INDEX_MAX_BYTES }, async (response, read) => {
      if (response.status !== 200) throw unreachable();
      return (await read()).toString('utf8');
    });
  }

  /** The latest release of an integration that is not a trial, with its archive. */
  async readLatestRelease(repository: Repository, etag: string | null = null): Promise<Answer<Release>> {
    const { value, etag: next } = await this.readRelease(repository, { etag });
    return { value: value && toIntegrationRelease(value), etag: next };
  }

  /** The latest release that is not a trial, or the one of a tag. */
  async readRelease(repository: Repository, { tag, etag = null }: { tag?: string; etag?: string | null } = {}): Promise<Answer<PublishedRelease>> {
    const base = `${this.#options.addresses.api}/repos/${toText(repository)}`;
    const answer = await this.#exchange(
      tag === undefined ? `${base}/releases/latest` : `${base}/releases/tags/${encodeURIComponent(tag)}`,
      { etag, maxBytes: RELEASE_MAX_BYTES },
      async (response, read) => {
        if (response.status === 404) return null;
        requireAnswer(response);
        return parseRelease(await read());
      },
    );
    if (answer.value === null) {
      // The same answer for a repository without a release and for none at all: a second question tells them apart.
      await this.#exchange(base, { etag: null, maxBytes: RELEASE_MAX_BYTES }, async (response) => {
        if (response.status === 404) {
          throw new ApiError(404, 'unknown_repository', 'There is no public repository at this address');
        }
        requireAnswer(response);
      });
      throw new ApiError(409, 'no_release', tag === undefined ? 'This repository has no release' : `This repository has no release ${tag}`);
    }
    return { ...answer, value: answer.value };
  }

  /** A small text attached to a release. Undefined when it is not there. */
  async readFile(repository: Repository, { tag, fileName }: Pick<Release, 'tag' | 'fileName'>, maxBytes: number): Promise<string | undefined> {
    const options = { etag: null, maxBytes, redirects: MAX_REDIRECTS };
    const { value } = await this.#exchange(this.#fileAddress(repository, tag, fileName), options, async (response, read) => {
      if (response.status === 404) return null;
      requireAnswer(response);
      return (await read()).toString('utf8');
    });
    return value ?? undefined;
  }

  /** A file of a repository or of a gist, as it is now. */
  async readBlueprint(place: BlueprintPlace, maxBytes: number): Promise<Buffer> {
    const { addresses } = this.#options;
    if (place.kind === 'file') {
      const path = place.file.map(encodeURIComponent).join('/');
      const { value } = await this.#exchange(`${addresses.raw}/${toText(place.repository)}/${path}`, { etag: null, maxBytes }, async (response, read) => {
        if (response.status === 404) throw unknownFile();
        requireAnswer(response);
        return read();
      });
      return value!;
    }
    // The answer holds the files: asking the host they are also served from is not needed.
    const { value } = await this.#exchange(`${addresses.api}/gists/${place.id}`, { etag: null, maxBytes: GIST_MAX_BYTES }, async (response, read) => {
      if (response.status === 404) throw unknownFile();
      requireAnswer(response);
      return read();
    });
    const file = findInGist(value!, place.anchor);
    if (file.truncated === true) throw tooLarge();
    const content = Buffer.from(file.content ?? '', 'utf8');
    if (content.length > maxBytes) throw tooLarge();
    return content;
  }

  /** Writes the archive of a release to a new file. Returns its SHA-256, in hexadecimal. */
  async download(
    repository: Repository,
    { tag, fileName }: Pick<Release, 'tag' | 'fileName'>,
    path: string,
    onProgress: (receivedBytes: number) => void,
    limits: { maxBytes: number; timeoutMs: number } = DOWNLOAD_LIMITS,
  ): Promise<string> {
    const hash = createHash('sha256');
    const file = await open(path, 'wx', 0o600);
    try {
      const options = { etag: null, ...limits, redirects: MAX_REDIRECTS };
      await this.#exchange(this.#fileAddress(repository, tag, fileName), options, async (response, _read, chunks) => {
        if (response.status === 404) throw new ApiError(409, 'no_archive', 'The archive is no longer in the release');
        requireAnswer(response);
        let received = 0;
        for await (const chunk of chunks()) {
          hash.update(chunk);
          await file.writeFile(chunk);
          received += chunk.length;
          onProgress(received);
        }
      });
    } finally {
      await file.close();
    }
    return hash.digest('hex');
  }

  #fileAddress(repository: Repository, tag: string, fileName: string): string {
    return `${this.#options.addresses.web}/${toText(repository)}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(fileName)}`;
  }

  /** One request and its answer, from the address to the last byte. */
  async #exchange<T>(
    address: string,
    options: { etag: string | null; maxBytes: number; timeoutMs?: number; redirects?: number },
    use: (response: Response, read: () => Promise<Buffer>, chunks: () => AsyncGenerator<Buffer>) => Promise<T>,
  ): Promise<Answer<T>> {
    const { etag, maxBytes, timeoutMs = DOCUMENT_TIMEOUT_MS, redirects = 0 } = options;
    if (this.rateLimitedUntil !== null) throw rateLimited();
    const idle = new AbortController();
    const idleMs = this.#options.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
    const timer = setTimeout(() => idle.abort(new Error('No answer')), idleMs);
    const signal = AbortSignal.any([idle.signal, this.#closing.signal, AbortSignal.timeout(timeoutMs)]);
    let response: Response | undefined;
    try {
      response = await this.#open(new URL(address), etag, redirects, signal);
      this.#noteRateLimit(response);
      if (response.status === 304 && etag !== null) return { value: undefined, etag };
      const { body } = response;
      const chunks = async function* () {
        let received = 0;
        for await (const chunk of (body ?? []) as AsyncIterable<Uint8Array>) {
          timer.refresh();
          received += chunk.length;
          if (received > maxBytes) throw tooLarge();
          yield Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        }
      };
      if (Number(response.headers.get('content-length') ?? 0) > maxBytes) throw tooLarge();
      const read = async (): Promise<Buffer> => {
        const parts: Buffer[] = [];
        for await (const chunk of chunks()) parts.push(chunk);
        return Buffer.concat(parts);
      };
      const value = await use(response, read, chunks);
      const tag = response.headers.get('etag');
      return { value, etag: tag !== null && tag.length <= 256 ? tag : null };
    } catch (error) {
      if (error instanceof ApiError || isFileError(error)) throw error;
      // The address of a download holds a temporary key: only its host may be written down.
      this.#options.log.info({ host: new URL(address).host, reason: reasonOf(error) }, 'GitHub could not be reached');
      throw unreachable();
    } finally {
      clearTimeout(timer);
      if (response && !response.bodyUsed) await response.body?.cancel().catch(() => {});
    }
  }

  async #open(url: URL, etag: string | null, redirects: number, signal: AbortSignal): Promise<Response> {
    const { addresses, fetch: send = fetch } = this.#options;
    for (let left = redirects; ; left -= 1) {
      if (!addresses.allows(url)) {
        throw new ApiError(502, 'address_not_allowed', 'GitHub redirects to an address that is not one of its own');
      }
      const response = await send(url, {
        redirect: 'manual',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal,
        headers: {
          'user-agent': `nexum-plus/${VERSION}`,
          // An archive must arrive as it is, and a small text must not become a large one.
          'accept-encoding': 'identity',
          'accept-language': '*',
          ...(url.href.startsWith(`${addresses.api}/`)
            ? { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' }
            : { accept: '*/*' }),
          ...(etag !== null && { 'if-none-match': etag }),
        },
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (redirects === 0) {
        throw new ApiError(409, 'repository_moved', 'This repository has moved: use its new address');
      }
      const target = location === null ? null : URL.parse(location, url);
      if (!target || left === 0) throw new Error('Bad redirection');
      url = target;
    }
  }

  #noteRateLimit({ status, headers }: Response): void {
    const isRefused = status === 429 || status === 403;
    const isSpent = headers.get('x-ratelimit-remaining') === '0';
    const retryAfter = Number(headers.get('retry-after') ?? Number.NaN);
    if (!isSpent && !(isRefused && (status === 429 || Number.isFinite(retryAfter)))) return;
    const now = Date.now();
    const reset = Number(headers.get('x-ratelimit-reset') ?? Number.NaN) * 1_000;
    const wanted = Number.isFinite(retryAfter) ? now + retryAfter * 1_000 : reset;
    const until = Number.isFinite(wanted) ? wanted : now;
    this.#rateLimitedUntil = Math.min(Math.max(until, now + SHORTEST_BACKOFF_MS), now + LONGEST_BACKOFF_MS);
    this.#options.log.info({ until: new Date(this.#rateLimitedUntil).toISOString() }, 'GitHub asks to wait');
    if (isRefused) throw rateLimited();
  }
}

function parseRelease(body: Buffer): PublishedRelease {
  let release: unknown;
  try {
    release = JSON.parse(body.toString('utf8'));
  } catch {
    throw unreachable();
  }
  if (!Value.Check(ReleaseSchema, release)) throw unreachable();
  const { tag_name: tag, published_at, body: notes } = release;
  const publishedAt = Date.parse(published_at ?? '');
  const files = release.assets.flatMap(({ name, size, digest, state = 'uploaded' }) =>
    state === 'uploaded' ? [{ fileName: name, size, digest: /^sha256:([0-9a-f]{64})$/.exec(digest ?? '')?.[1] ?? null }] : [],
  );
  return { tag, publishedAt: Number.isNaN(publishedAt) ? null : publishedAt, notes: notes ?? '', files };
}

/** The file an address names or, without one, the first that can hold rules. */
function findInGist(body: Buffer, anchor: string | null): { filename: string; content?: string; truncated?: boolean } {
  let gist: unknown;
  try {
    gist = JSON.parse(body.toString('utf8'));
  } catch {
    throw unreachable();
  }
  if (!Value.Check(GistSchema, gist)) throw unreachable();
  // As the page of a gist names its files: `my rules.yaml` is at `#file-my-rules-yaml`.
  const anchorOf = (name: string) => `file-${name.toLowerCase().replace(/[^a-z0-9_]+/g, '-')}`;
  const file = Object.values(gist.files).find(({ filename }) => (anchor === null ? /\.ya?ml$/i.test(filename) : anchorOf(filename) === anchor));
  if (!file) throw unknownFile();
  return file;
}

/** The version a tag stands for: `v1.4.0` or `1.4.0`. */
export function versionOfTag(tag: string): string | undefined {
  const version = tag.replace(/^v/, '');
  return isVersion(version) ? version : undefined;
}

function toIntegrationRelease({ files, ...release }: PublishedRelease): Release {
  const [archive, ...others] = files.flatMap((file) => {
    const parsed = parseArchiveName(file.fileName);
    return parsed ? [{ ...parsed, ...file }] : [];
  });
  if (!archive) {
    throw new ApiError(409, 'no_archive', 'Its latest release has no file named nexum-<id>-<version>.tar.gz');
  }
  if (others.length > 0) throw new ApiError(409, 'several_archives', 'Its latest release has several archives');
  if (versionOfTag(release.tag) !== archive.version) {
    throw new ApiError(422, 'version_mismatch', 'The tag of its latest release is not the version of the archive');
  }
  return { ...release, ...archive };
}

function requireAnswer({ status }: Response): void {
  if (status !== 200) throw unreachable();
}

function unreachable(): ApiError {
  return new ApiError(502, 'github_unreachable', 'GitHub cannot be reached, or did not answer as expected');
}

function unknownFile(): ApiError {
  return new ApiError(404, 'unknown_file', 'There is no such public file on GitHub');
}

function rateLimited(): ApiError {
  return new ApiError(503, 'rate_limited', 'GitHub was asked too much from this address: wait');
}

function tooLarge(): ApiError {
  return new ApiError(422, 'too_large', 'It is larger than what is accepted');
}

function isFileError(error: unknown): boolean {
  const { syscall, code } = error as NodeJS.ErrnoException;
  return syscall === 'write' || syscall === 'open' || code === 'ENOSPC';
}

function reasonOf(error: unknown): string {
  const { message, cause } = error as Error;
  return cause instanceof Error ? cause.message : message;
}
