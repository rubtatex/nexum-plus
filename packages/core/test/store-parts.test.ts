import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { CommandRefusal, TransportError } from '@nexumplus/sdk';
import { createTar, packIntegration } from '@nexumplus/sdk/pack';
import { pino } from 'pino';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { GITHUB, GitHub, toLocalGitHub, type GitHubOptions } from '../src/store/github.ts';
import { parseIndex } from '../src/store/index-file.ts';
import { parseAddress, parseCoordinates, toIssuesUrl } from '../src/store/repository.ts';
import { toPlainLines } from '../src/store/texts.ts';
import { INTEGRATION_RULES, unpack, type UnpackLimits } from '../src/store/unpack.ts';
import { compareVersions } from '../src/store/versions.ts';
import { readCommunityManifest } from '../src/store/versions-folder.ts';
import { VERSION } from '../src/version.ts';
import { BAD_ARCHIVES, MANIFEST, packSample, toEntries } from './store-samples.ts';

const log = pino({ level: 'silent' });

function makeFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'nexum-store-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** Every file below, with `/`. */
const listFiles = (folder: string) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1).replaceAll('\\', '/'))
    .sort();

describe('an address', () => {
  it('is owner/name or its page on GitHub, and nothing else', () => {
    expect(parseAddress('some-one/some.thing_2')).toEqual({ owner: 'some-one', name: 'some.thing_2' });
    expect(parseAddress('https://github.com/a/b')).toEqual({ owner: 'a', name: 'b' });
    for (const text of [
      '', 'a', 'a/', '/b', 'a/b/c', 'a/..', 'a/.', '../b', 'a/b.git', 'a/b?c', 'a/b#c', 'a/b ', ' a/b', 'a/b\n', 'a/%2e%2e', 'a\\b', '-a/b', 'a@c/b',
      'http://github.com/a/b', 'https://github.com/a/b/', 'https://github.com/a/b/releases', 'https://github.com.evil.example/a/b', 'https://evil.example/a/b',
      'https://github.com@evil.example/a', 'HTTPS://GITHUB.COM/a/b', 'https://github.com/https://github.com/a/b', 'git@github.com:a/b', 'file:///a/b', '//evil/a',
    ]) {
      expect(() => parseAddress(text), text).toThrow(expect.objectContaining({ code: 'invalid_repository' }));
    }
    expect(parseCoordinates('https://github.com/a/b')).toBeUndefined();
  });

  it('of the issues is only made from owner/name', () => {
    expect(toIssuesUrl('some-one/some.thing_2')).toBe('https://github.com/some-one/some.thing_2/issues');
    for (const text of ['', 'a', 'a/b/c', 'a/..', '../b', 'a/b?c', 'a/b#c', 'a/b\n', 'a@c/b', 'https://github.com/a/b', 'javascript:alert(1)', '//evil/a', '"/b']) {
      expect(toIssuesUrl(text), text).toBeNull();
    }
  });
});

describe('versions', () => {
  it('are in the order of semver', () => {
    const ordered = ['0.9.0', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.10.0', '2.0.0'];
    const shuffled = [...ordered].reverse();
    expect(shuffled.sort(compareVersions)).toEqual(ordered);
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('1.2.3-a.1', '1.2.3-a.1')).toBe(0);
  });
});

describe('the index', () => {
  const entry = { id: 'one', repository: 'a/one', name: 'One' };
  const parse = (integrations: unknown[], more: object = {}) => parseIndex(JSON.stringify({ schemaVersion: 1, integrations, ...more }));

  it('loses a bad entry without losing the others, and ignores what it does not know', () => {
    const digests = { '1.0.0': `sha256:${'a'.repeat(64)}` };
    const parsed = parse(
      [
        { ...entry, description: 'It is one', digests, stars: 5 },
        null, 'text', {}, { ...entry, id: 'Two' }, { ...entry, id: 'con' }, { ...entry, id: '../x' }, { ...entry, id: 'url', repository: 'https://github.com/a/one' },
        { ...entry, id: 'host', repository: 'evil.example/a/b' }, { ...entry, id: 'name', name: 'Tricky\u202e' }, { ...entry, id: 'long', name: 'x'.repeat(300) },
        { ...entry, id: 'digest', digests: { '1.0.0': 'md5:1' } },
        { ...entry, name: 'The same id again' },
        { ...entry, id: 'last' },
      ],
      { comment: 'unknown' },
    );
    expect(parsed).toMatchObject({ state: 'ok', ignored: 12 });
    if (parsed.state !== 'ok') return;
    expect(parsed.entries.map(({ id, name }) => [id, name])).toEqual([['one', 'One'], ['last', 'One']]);
    expect(parsed.entries[0]!.digests.get('1.0.0')).toBe('a'.repeat(64));
  });

  it('says when it is not one, or is for a later server', () => {
    for (const text of ['', '<html>', '[]', 'null', '{}', '{"schemaVersion":1}', '{"schemaVersion":"1","integrations":[]}', '{"schemaVersion":0,"integrations":[]}']) {
      expect(parseIndex(text), text).toEqual({ state: 'invalid' });
    }
    expect(parseIndex('{"schemaVersion":2,"list":{}}')).toEqual({ state: 'unsupported' });
    expect(parse(Array.from({ length: 1500 }, (_, index) => ({ ...entry, id: `i${index}` })))).toMatchObject({ ignored: 500 });
  });

  it('is described by an example that this server reads whole', () => {
    const text = readFileSync(new URL('../../../docs/store/index.example.json', import.meta.url), 'utf8');
    expect(parseIndex(text)).toMatchObject({ state: 'ok', ignored: 0 });
  });
});

describe('notes of a release', () => {
  it('are plain text of a reasonable length', () => {
    expect(toPlainLines('a\r\n\tb\u202e\u0007c', 100)).toBe('a\n  bc');
    expect(toPlainLines('x'.repeat(100), 10)).toHaveLength(10);
  });
});

describe('an archive', () => {
  const unpackBytes = async (bytes: Buffer, limits: UnpackLimits = INTEGRATION_RULES.limits) => {
    const folder = makeFolder();
    const target = join(folder, 'inside', 'content');
    mkdirSync(target, { recursive: true });
    writeFileSync(join(folder, 'archive'), bytes);
    let error: unknown;
    await unpack(join(folder, 'archive'), target, { ...INTEGRATION_RULES, limits }).catch((reason: unknown) => (error = reason));
    return { target, error, outside: listFiles(folder).filter((file) => !file.startsWith('inside/content/') && file !== 'archive') };
  };

  it('made by the helper is accepted, and is the same each time', async () => {
    const packed = await packSample('2.0.0');
    expect((await packSample('2.0.0')).sha256).toBe(packed.sha256);
    expect(packed).toMatchObject({ id: 'sample_wave', version: '2.0.0', tag: 'v2.0.0', fileName: 'nexum-sample_wave-2.0.0.tar.gz', warnings: [] });
    const { target, error } = await unpackBytes(packed.archive);
    expect(error).toBeUndefined();
    expect(listFiles(target)).toEqual([...packed.files].sort());
    expect(readCommunityManifest(target)).toMatchObject({ id: 'sample_wave', version: '2.0.0', official: false });
  });

  it('may hold folders, long paths and the headers of GNU tar', async () => {
    const long = `dist/${'a'.repeat(80)}/${'b'.repeat(80)}.js`;
    const tar = createTar(toEntries(MANIFEST, { path: 'cards/', type: '5' }, { path: 'translations/', type: '5' }, { path: long, content: Buffer.from('ok') }));
    const { target, error } = await unpackBytes(gzipSync(tar));
    expect(error).toBeUndefined();
    expect(readFileSync(join(target, long), 'utf8')).toBe('ok');

    const gnu = createTar(toEntries());
    for (let at = 0; gnu[at] !== 0; at += 512 * (1 + Math.ceil(Number.parseInt(gnu.toString('latin1', at + 124, at + 135), 8) / 512))) {
      gnu.write('ustar  \0', at + 257, 'latin1');
      gnu.write('        ', at + 148, 'latin1');
      const sum = gnu.subarray(at, at + 512).reduce((total, byte) => total + byte, 0);
      gnu.write(`${sum.toString(8).padStart(6, '0')}\0 `, at + 148, 'latin1');
    }
    expect((await unpackBytes(gzipSync(gnu))).error).toBeUndefined();
  });

  it.each(Object.entries(BAD_ARCHIVES))('is refused: %s', async (_name, { code, archive }) => {
    const { target, error, outside } = await unpackBytes(archive());
    // Nothing is ever written outside, whatever the reason.
    expect(outside).toEqual([]);
    if (error) {
      expect(error).toMatchObject({ code });
      return;
    }
    // Good as an archive: its manifest is what is wrong. The id and the version are compared by the store.
    if (code === 'id_mismatch' || code === 'version_mismatch') return;
    expect(() => readCommunityManifest(target)).toThrow(expect.objectContaining({ code }));
  });

  it('that is a bomb is given up before it is unpacked', async () => {
    const written = vi.fn();
    const { target, error } = await unpackBytes(BAD_ARCHIVES.bomb!.archive());
    expect(error).toMatchObject({ code: 'too_large' });
    for (const file of listFiles(target)) written(readFileSync(join(target, file)).length);
    expect(written.mock.calls.flat().every((size: number) => size < 10_000)).toBe(true);
    // Too many bytes over several files that are each acceptable.
    const many = createTar(toEntries(MANIFEST, ...[1, 2, 3].map((index) => ({ path: `dist/${index}`, content: Buffer.alloc(600) }))));
    expect((await unpackBytes(gzipSync(many), { unpackedBytes: 4_000, fileBytes: 1_000, entries: 10 })).error).toMatchObject({ code: 'too_large' });
  });
});

describe('the helper for authors', () => {
  const make = (files: Record<string, string>) => {
    const folder = makeFolder();
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(folder, path, '..'), { recursive: true });
      writeFileSync(join(folder, path), content);
    }
    return folder;
  };
  const manifest = JSON.stringify(MANIFEST);

  it('takes what belongs in an archive and says what will not work', async () => {
    const packed = await packIntegration(
      make({
        'manifest.json': manifest,
        'dist/index.js': `import { x } from 'left-pad';\nimport 'node:fs';\nimport './other.js';`,
        'dist/index.js.map': '{}',
        'src/index.ts': '',
        'node_modules/a/index.js': '',
        'package.json': '{}',
        'README.md': 'Hello',
        LICENSE: 'LGPL',
      }),
    );
    expect(packed.files).toEqual(['LICENSE', 'README.md', 'dist/index.js', 'manifest.json']);
    expect(packed.warnings).toEqual([expect.stringContaining('"left-pad"')]);
    expect(packed.sha256).toBe(createHash('sha256').update(packed.archive).digest('hex'));
  });

  it('refuses what the server would refuse', async () => {
    const code = { 'dist/index.js': 'x' };
    await expect(packIntegration(make({ 'manifest.json': manifest }))).rejects.toThrow('build the integration');
    await expect(packIntegration(make(code))).rejects.toThrow('manifest.json is missing');
    await expect(packIntegration(make({ ...code, 'manifest.json': manifest, 'dist/a b.js': 'x' }))).rejects.toThrow('not allowed');
    await expect(packIntegration(make({ ...code, 'manifest.json': manifest, 'dist/x.node': 'x' }))).rejects.toThrow('compiled');
    for (const wrong of [{ id: 'Bad' }, { version: '1.0' }, { version: 'v1.0.0' }, { apiVersion: 9 }]) {
      await expect(packIntegration(make({ ...code, 'manifest.json': JSON.stringify({ ...MANIFEST, ...wrong }) }))).rejects.toThrow();
    }
  });
});

describe('errors of the SDK', () => {
  it('are recognised when they come from the copy an integration brings', () => {
    class Bundled extends Error {
      override name = 'CommandRefusal';
      code = 'jammed';
    }
    expect(new Bundled() instanceof CommandRefusal).toBe(true);
    expect(new Bundled() instanceof TransportError).toBe(false);
    expect(new Error('no') instanceof CommandRefusal).toBe(false);
    expect(new CommandRefusal('a', 'b') instanceof CommandRefusal).toBe(true);
    class Own extends CommandRefusal {}
    expect(new CommandRefusal('a', 'b') instanceof Own).toBe(false);
    expect(new Own('a', 'b') instanceof Own).toBe(true);
  });
});

describe('asking GitHub', () => {
  const REPOSITORY = { owner: 'a', name: 'b' };
  const digest = 'c'.repeat(64);
  const release = {
    tag_name: 'v1.2.0',
    published_at: '2026-12-01T10:00:00Z',
    body: 'Notes',
    assets: [
      { name: 'other.zip', size: 5 },
      { name: 'nexum-one-1.2.0.tar.gz', size: 7, state: 'uploaded', digest: `sha256:${digest}`, browser_download_url: 'https://evil.example/x' },
    ],
  };
  type Fetch = typeof fetch;

  /** Real addresses, and answers that never leave this process. */
  function ask(answer: (url: URL, init: RequestInit) => Response | Promise<Response>, options: Partial<GitHubOptions> = {}) {
    const send = vi.fn(async (url: URL, init: RequestInit) => answer(url, init));
    const github = new GitHub({ addresses: GITHUB, index: 'o/n/HEAD/index.json', log, fetch: send as unknown as Fetch, ...options });
    return { github, send, urls: () => send.mock.calls.map(([url]) => url.href) };
  }
  const json = (value: unknown, init?: ResponseInit) => new Response(JSON.stringify(value), init);
  const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
  const target = () => join(makeFolder(), 'archive');
  const ASSET = { tag: 'v1.2.0', fileName: 'nexum-one-1.2.0.tar.gz' };

  it('makes every address from the coordinates of a repository', async () => {
    const { github, urls } = ask((url) => (url.host === 'raw.githubusercontent.com' ? new Response('{}') : json(release)));
    await github.readIndex(null);
    const { value } = await github.readLatestRelease(REPOSITORY);
    expect(urls()).toEqual(['https://raw.githubusercontent.com/o/n/HEAD/index.json', 'https://api.github.com/repos/a/b/releases/latest']);
    expect(value).toEqual({
      id: 'one', version: '1.2.0', tag: 'v1.2.0', fileName: ASSET.fileName, size: 7, digest, notes: 'Notes', publishedAt: Date.parse('2026-12-01T10:00:00Z'),
    });
  });

  it('says which program asks, and nothing else', async () => {
    const { github, send } = ask(() => json(release, { headers: { 'set-cookie': 'a=b' } }));
    await github.readLatestRelease(REPOSITORY);
    await github.readLatestRelease(REPOSITORY, '"tag"');
    const [first, second] = send.mock.calls.map(([, init]) => init);
    expect(first).toMatchObject({ redirect: 'manual', credentials: 'omit' });
    expect(first!.headers).toEqual({
      'user-agent': `nexum-plus/${VERSION}`,
      'accept-encoding': 'identity',
      'accept-language': '*',
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
    });
    expect(second!.headers).toEqual({ ...first!.headers, 'if-none-match': '"tag"' });
  });

  it('follows a download to the hosts of GitHub only', async () => {
    const content = Buffer.from('archive');
    for (const host of ['release-assets.githubusercontent.com', 'objects.githubusercontent.com']) {
      const { github, urls } = ask((url) => (url.host === 'github.com' ? redirect(`https://${host}/x?key=1`) : new Response(content)));
      const path = target();
      expect(await github.download(REPOSITORY, ASSET, path, () => {})).toBe(createHash('sha256').update(content).digest('hex'));
      expect(readFileSync(path)).toEqual(content);
      expect(urls()).toEqual([`https://github.com/a/b/releases/download/v1.2.0/${ASSET.fileName}`, `https://${host}/x?key=1`]);
    }
    for (const location of [
      'https://evil.example/x', 'http://github.com/x', 'https://github.com.evil.example/', 'https://github.com:8443/x', 'https://user@github.com/x', '//evil.example/x',
      'https://gist.githubusercontent.com/x', 'http://127.0.0.1/', 'file:///etc/passwd', 'data:text/plain,x', 'https://169.254.169.254/',
    ]) {
      const { github, send } = ask(() => redirect(location));
      await expect(github.download(REPOSITORY, ASSET, target(), () => {}), location).rejects.toMatchObject({ code: 'address_not_allowed' });
      expect(send).toHaveBeenCalledTimes(1);
    }
  });

  it('gives up a redirection that never ends or leads nowhere, and never follows one elsewhere than for a download', async () => {
    const loop = ask(() => redirect('https://github.com/again'));
    await expect(loop.github.download(REPOSITORY, ASSET, target(), () => {})).rejects.toMatchObject({ code: 'github_unreachable' });
    expect(loop.send).toHaveBeenCalledTimes(4);
    const lost = ask(() => new Response(null, { status: 302 }));
    await expect(lost.github.download(REPOSITORY, ASSET, target(), () => {})).rejects.toMatchObject({ code: 'github_unreachable' });
    const moved = ask(() => redirect('https://api.github.com/repositories/1'));
    await expect(moved.github.readLatestRelease(REPOSITORY)).rejects.toMatchObject({ code: 'repository_moved' });
    expect(moved.send).toHaveBeenCalledTimes(1);
  });

  it('for development, covers one address and no longer GitHub', () => {
    const { allows, api } = toLocalGitHub('http://127.0.0.1:8700');
    expect(api).toBe('http://127.0.0.1:8700/api');
    expect(allows(new URL('http://127.0.0.1:8700/assets/x'))).toBe(true);
    for (const url of ['https://github.com/a', 'http://127.0.0.1:8701/', 'https://127.0.0.1:8700/', 'http://localhost:8700/']) expect(allows(new URL(url)), url).toBe(false);
  });

  it('stops reading what is too large, whatever its header says', async () => {
    const endless = (onPull: () => void) =>
      new ReadableStream<Uint8Array>({
        pull: (controller) => {
          onPull();
          controller.enqueue(new Uint8Array(256 * 1024));
        },
      });
    const pulls = vi.fn();
    const { github } = ask(() => new Response(endless(pulls), { headers: { 'content-length': '10' } }));
    await expect(github.readIndex(null)).rejects.toMatchObject({ code: 'too_large' });
    await expect(github.readLatestRelease(REPOSITORY)).rejects.toMatchObject({ code: 'too_large' });
    expect(pulls.mock.calls.length).toBeLessThan(20);
    await expect(github.download(REPOSITORY, ASSET, target(), () => {})).rejects.toMatchObject({ code: 'too_large' });
    // 20 MiB, in pieces of 256 KiB.
    expect(pulls.mock.calls.length).toBeLessThan(110);

    const announced = ask(() => new Response(endless(pulls), { headers: { 'content-length': '99999999' } }));
    pulls.mockClear();
    await expect(announced.github.download(REPOSITORY, ASSET, target(), () => {})).rejects.toMatchObject({ code: 'too_large' });
    expect(pulls.mock.calls.length).toBeLessThan(3);
  });

  it('does not wait for ever, neither for an answer nor in the middle of one', async () => {
    const server = createServer((request, response) => {
      if (request.url!.startsWith('/raw')) return;
      response.writeHead(200, { 'content-length': '1000' });
      response.write('a little');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => {
      server.closeAllConnections();
      server.close();
    });
    const addresses = toLocalGitHub(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    const github = new GitHub({ addresses, index: 'o/n/HEAD/index.json', log, idleTimeoutMs: 60 });
    await expect(github.readIndex(null)).rejects.toMatchObject({ code: 'github_unreachable' });
    await expect(github.readLatestRelease(REPOSITORY)).rejects.toMatchObject({ code: 'github_unreachable' });
    await expect(github.download(REPOSITORY, ASSET, target(), () => {})).rejects.toMatchObject({ code: 'github_unreachable' });

    const patient = new GitHub({ addresses, index: 'o/n/HEAD/index.json', log });
    const asked = expect(patient.readIndex(null)).rejects.toMatchObject({ code: 'github_unreachable' });
    patient.close();
    await asked;
  });

  it('waits when GitHub asks to, and no longer than reasonable', async () => {
    const minutes = (github: GitHub) => Math.round((github.rateLimitedUntil! - Date.now()) / 60_000);
    const limited = (status: number, headers: Record<string, string>) => ask(() => new Response('{}', { status, headers }));
    const inMinutes = (count: number) => String(Math.round(Date.now() / 1000) + count * 60);

    const spent = limited(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': inMinutes(30) });
    await expect(spent.github.readLatestRelease(REPOSITORY)).rejects.toMatchObject({ statusCode: 503, code: 'rate_limited' });
    expect(minutes(spent.github)).toBe(30);
    // Nothing more is asked meanwhile.
    await expect(spent.github.readIndex(null)).rejects.toMatchObject({ code: 'rate_limited' });
    expect(spent.send).toHaveBeenCalledTimes(1);

    for (const [status, headers, expected] of [
      [429, { 'retry-after': '600' }, 10],
      [429, {}, 1],
      [403, { 'retry-after': '1' }, 1],
      [403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '99999999999' }, 120],
      [403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': 'never' }, 1],
    ] as const) {
      const { github } = limited(status, headers);
      await expect(github.readLatestRelease(REPOSITORY)).rejects.toMatchObject({ code: 'rate_limited' });
      expect(minutes(github)).toBe(expected);
    }
    // The last answer allowed is still an answer.
    const last = ask(() => json(release, { headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': inMinutes(5) } }));
    expect((await last.github.readLatestRelease(REPOSITORY)).value?.version).toBe('1.2.0');
    expect(minutes(last.github)).toBe(5);
    // Refused for another reason.
    await expect(limited(403, {}).github.readLatestRelease(REPOSITORY)).rejects.toMatchObject({ code: 'github_unreachable' });
  });

  it('tells a missing repository from one without a release', async () => {
    const missing = ask(() => json({ message: 'Not Found' }, { status: 404 }));
    await expect(missing.github.readLatestRelease(REPOSITORY)).rejects.toMatchObject({ statusCode: 404, code: 'unknown_repository' });
    const empty = ask((url) => (url.pathname.endsWith('/latest') ? json({}, { status: 404 }) : json({ private: false })));
    await expect(empty.github.readLatestRelease(REPOSITORY)).rejects.toMatchObject({ statusCode: 409, code: 'no_release' });
  });

  it('refuses a release that does not follow the convention, and an answer that is not one', async () => {
    const [, archive] = release.assets;
    for (const [changes, code] of [
      [{ assets: [] }, 'no_archive'],
      [{ assets: [{ ...archive, state: 'starter' }] }, 'no_archive'],
      [{ assets: [{ ...archive, name: 'nexum-one-1.2.0.zip' }] }, 'no_archive'],
      [{ assets: [archive, { ...archive, name: 'nexum-two-1.2.0.tar.gz' }] }, 'several_archives'],
      [{ tag_name: 'v1.2.1' }, 'version_mismatch'],
      [{ tag_name: 'latest' }, 'version_mismatch'],
      [{ tag_name: '../../x' }, 'version_mismatch'],
      [{ assets: 'none' }, 'github_unreachable'],
      [{ tag_name: 5 }, 'github_unreachable'],
    ] as const) {
      const { github } = ask(() => json({ ...release, ...changes }));
      await expect(github.readLatestRelease(REPOSITORY), JSON.stringify(changes)).rejects.toMatchObject({ code });
    }
    await expect(ask(() => new Response('<html>')).github.readLatestRelease(REPOSITORY)).rejects.toMatchObject({ code: 'github_unreachable' });
    await expect(ask(() => new Response('', { status: 500 })).github.readIndex(null)).rejects.toMatchObject({ code: 'github_unreachable' });
    // Without a tag that starts with "v", and without a digest: both are fine.
    const { github } = ask(() => json({ ...release, tag_name: '1.2.0', assets: [{ ...archive, digest: null }] }));
    expect((await github.readLatestRelease(REPOSITORY)).value).toMatchObject({ tag: '1.2.0', digest: null });
  });

  it('does not lead a file outside, whatever the archive is called', async () => {
    const folder = makeFolder();
    const { github } = ask(() => json({ ...release, assets: [{ ...release.assets[1], name: '../../nexum-one-1.2.0.tar.gz' }] }));
    await expect(github.readLatestRelease(REPOSITORY)).rejects.toMatchObject({ code: 'no_archive' });
    expect(existsSync(join(folder, '..', 'nexum-one-1.2.0.tar.gz'))).toBe(false);
  });
});

describe('configuration of the store', () => {
  const read = (env: Record<string, string>) => loadConfig(env);

  it('has its index on GitHub, by default or elsewhere', () => {
    expect(read({})).toMatchObject({ storeIndex: 'rubtatex/nexum-plus-store/HEAD/index.json', fakeGitHub: null, github: { api: 'https://api.github.com' } });
    expect(read({ NEXUM_STORE_INDEX: 'me/list' }).storeIndex).toBe('me/list/HEAD/index.json');
    expect(read({ NEXUM_STORE_INDEX: 'https://raw.githubusercontent.com/me/list/main/a/b.json' }).storeIndex).toBe('me/list/main/a/b.json');
    for (const wrong of ['x', 'https://example.com/index.json', 'https://raw.githubusercontent.com/me/list/../../x', 'https://raw.githubusercontent.com/me/list', 'https://raw.githubusercontent.com/me/list/main/a?b']) {
      expect(() => read({ NEXUM_STORE_INDEX: wrong }), wrong).toThrow('NEXUM_STORE_INDEX');
    }
  });

  it('can have a fake GitHub on this machine only', () => {
    expect(read({ NEXUM_DEV_GITHUB: 'http://127.0.0.1:8700' })).toMatchObject({ fakeGitHub: 'http://127.0.0.1:8700', github: { web: 'http://127.0.0.1:8700/web' } });
    for (const wrong of ['http://192.168.1.2:8700', 'https://example.com', 'http://127.0.0.1.example.com', 'http://user@127.0.0.1:1', 'http://127.0.0.1:8700/path', 'x']) {
      expect(() => read({ NEXUM_DEV_GITHUB: wrong }), wrong).toThrow('NEXUM_DEV_GITHUB');
    }
  });
});
