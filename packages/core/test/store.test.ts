import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';
import { createTar, toArchiveName } from '@nexumplus/sdk/pack';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Permission } from '../src/access/permissions.ts';
import type { StoreIntegration, StorePreview, StoreState } from '../src/api/types.ts';
import type { ServerOptions } from '../src/server.ts';
import { MIGRATIONS } from '../src/storage/migrations.ts';
import { migrate, openSqliteStorage } from '../src/storage/sqlite.ts';
import type { Storage } from '../src/storage/storage.ts';
import { toLocalGitHub } from '../src/store/github.ts';
import { startFakeGitHub } from './fake-github.ts';
import { API_PERMISSIONS, browser, connect, onboard, signInAs, startTestServer, withToken } from './helpers.ts';
import { BAD_ARCHIVES, GitHubFolder, MANIFEST, packSample, SAMPLE, toEntries, writeSamples } from './store-samples.ts';

const error = (status: number, code: string) => ({ status, body: { error: { code } } });
const INDEX = 'nexum-samples/store/HEAD/index.json';
const ID = 'sample_wave';
type Send = ReturnType<typeof browser>;

function makeFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'nexum-store-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return folder;
}

/** A GitHub with the sample in version 1, and nobody listed unless the test says so. */
async function startGitHub() {
  const folder = new GitHubFolder(join(makeFolder(), 'github'));
  const packed = { '1.0.0': await packSample('1.0.0'), '2.0.0': await packSample('2.0.0') };
  const release = (version: '1.0.0' | '2.0.0') =>
    folder.publish(SAMPLE, packed[version].tag, { [packed[version].fileName]: packed[version].archive });
  release('1.0.0');
  folder.write('index.json', { schemaVersion: 1, integrations: [{ id: ID, repository: SAMPLE, name: 'Sample wave' }] });
  const fake = await startFakeGitHub(folder.path);
  onTestFinished(() => fake.close());
  return { ...fake, fake, folder, packed, release };
}
type GitHub = Awaited<ReturnType<typeof startGitHub>>;

/** A server with a store of its own, or the one given to start again on the same data. */
async function startStore(
  github: GitHub,
  { data = makeFolder(), storage, cookie, ...options }: Partial<ServerOptions> & { data?: string; storage?: Storage; cookie?: string; store?: never } = {},
  store: Partial<ServerOptions['store']> = {},
) {
  const path = join(data, 'integrations');
  const server = await startTestServer({
    ...(storage && { storage }),
    ...options,
    store: { path, github: toLocalGitHub(github.origin), index: INDEX, ...store },
  });
  const { cookie: signedIn } = cookie ? { cookie } : await onboard(server);
  const send = browser(server, signedIn);
  const preview = async (body: object = { id: ID }) => {
    const answer = await send('POST', '/store/previews', body);
    expect(answer, JSON.stringify(answer.body)).toMatchObject({ status: 201 });
    return answer.body as StorePreview;
  };
  const install = async (body?: object): Promise<StoreIntegration> => {
    const { id, sha256 } = await preview(body);
    const answer = await send('POST', `/store/previews/${id}/confirm`, { sha256 });
    expect(answer, JSON.stringify(answer.body)).toMatchObject({ status: 200 });
    return answer.body as StoreIntegration;
  };
  const read = async (id = ID) => ((await send('GET', '/store')).body as StoreState).integrations.find((item) => item.id === id);
  return { server, send, preview, install, read, path, data, cookie: signedIn };
}

/** Enables the sample and adds its device. */
async function addWave(send: Send, id = ID): Promise<{ entry: string; device: string }> {
  expect((await send('PATCH', `/integrations/${id}`, { enabled: true })).body).toMatchObject({ enabled: true, error: null });
  const flow = await send('POST', '/flows', { integration: id });
  const done = await send('POST', `/flows/${flow.body.id}`, { step: flow.body.step, values: { name: 'Mine' } });
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  const entries = (await send('GET', '/entries')).body as { id: string; integration: string; devices: string[]; status: string }[];
  const entry = entries.find(({ integration }) => integration === id)!;
  expect(entry.status).toBe('ready');
  return { entry: entry.id, device: entry.devices[0]! };
}

const foldersOf = (path: string, id = ID) => (existsSync(join(path, id)) ? readdirSync(join(path, id)).sort() : []);
const folderName = ({ version, sha256 }: { version: string; sha256: string }) => `${version}_${sha256.slice(0, 16)}`;

describe('installing', () => {
  it('shows what it is, then installs exactly that, disabled', async () => {
    const github = await startGitHub();
    github.release('2.0.0');
    const { send, preview, path, read } = await startStore(github);
    const shown = await preview();
    const { sha256, archive } = github.packed['2.0.0'];
    expect(shown).toEqual({
      id: expect.any(String),
      sha256,
      size: archive.length,
      expiresAt: expect.any(String),
      action: 'install',
      integration: { id: ID, name: 'Sample wave', description: 'A simulated device, to try the store. Now with a speed.', version: '2.0.0' },
      repository: SAMPLE,
      listed: true,
      listedRepository: null,
      asks: { transports: ['bluetooth', 'network'], cards: ['Wave gauge'], discovery: ['bluetooth'] },
      checkedAgainst: ['github'],
      release: { tag: 'v2.0.0', publishedAt: '2026-12-01T10:00:00.000Z', notes: 'Release v2.0.0' },
      installedVersion: null,
      enabled: false,
      entries: 0,
      formerRepository: null,
    });
    // Nothing changed yet.
    expect(foldersOf(path)).toEqual([]);
    expect(await send('PATCH', `/integrations/${ID}`, { enabled: true })).toMatchObject(error(404, 'unknown_integration'));

    const { body } = await send('POST', `/store/previews/${shown.id}/confirm`, { sha256 });
    expect(body).toMatchObject({ id: ID, version: '2.0.0', enabled: false, sha256, previousVersion: null, broken: null, operation: null });
    expect(foldersOf(path)).toEqual([folderName(github.packed['2.0.0'])]);
    expect(readdirSync(join(path, '.tmp'))).toEqual([]);
    expect(await read()).toMatchObject({ version: '2.0.0' });
    expect((await send('GET', '/integrations')).body).toContainEqual(expect.objectContaining({ id: ID, enabled: false, official: false }));
  });

  it('refuses a confirmation that does not name what was shown, or comes twice', async () => {
    const github = await startGitHub();
    const { server, send, preview, path } = await startStore(github);
    const { id, sha256 } = await preview();
    const confirm = (body: object, as: Send = send, of = id) => as('POST', `/store/previews/${of}/confirm`, body);
    expect(await confirm({ sha256: github.packed['2.0.0'].sha256 })).toMatchObject(error(409, 'preview_mismatch'));
    for (const body of [{}, { sha256: 'x' }, { sha256: sha256.toUpperCase() }, { sha256, version: '1.0.0' }]) {
      expect(await confirm(body)).toMatchObject(error(400, 'invalid_request'));
    }
    expect(await confirm({ sha256 }, send, 'other')).toMatchObject(error(404, 'unknown_preview'));
    // What one administrator was shown is not confirmed by another.
    const other = browser(server, (await signInAs(server, 'admin', 'second')).cookie);
    expect(await confirm({ sha256 }, other)).toMatchObject(error(404, 'unknown_preview'));
    expect(await other('DELETE', `/store/previews/${id}`)).toMatchObject(error(404, 'unknown_preview'));
    expect(foldersOf(path)).toEqual([]);

    const answers = await Promise.all([confirm({ sha256 }), confirm({ sha256 })]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 404]);
    expect(await confirm({ sha256 })).toMatchObject(error(404, 'unknown_preview'));
  });

  it('installs what was shown even when the release has changed since', async () => {
    const github = await startGitHub();
    const { send, preview } = await startStore(github);
    const { id, sha256 } = await preview();
    github.release('2.0.0');
    const swapped = await packSample('1.0.0', { code: 'globalThis.swapped = true; export default {};' });
    github.folder.publish(SAMPLE, 'v1.0.0', { [swapped.fileName]: swapped.archive });
    const before = github.fake.requests.length;
    expect((await send('POST', `/store/previews/${id}/confirm`, { sha256 })).body).toMatchObject({ version: '1.0.0', sha256 });
    expect(github.fake.requests).toHaveLength(before);
    await addWave(send);
    expect(globalThis).not.toHaveProperty('swapped');
  });

  it('refuses a confirmation after something else changed', async () => {
    const github = await startGitHub();
    const { send, preview, install } = await startStore(github);
    const first = await preview();
    github.release('2.0.0');
    await install();
    expect(await send('POST', `/store/previews/${first.id}/confirm`, { sha256: first.sha256 })).toMatchObject(error(409, 'store_changed'));
    const second = await send('POST', '/store/previews', { id: ID });
    expect(second).toMatchObject(error(409, 'already_installed'));
  });

  it('imports nothing before it is enabled', async () => {
    const github = await startGitHub();
    const spy = await packSample('1.0.0', { code: 'globalThis.storeImported = true; export default {};' });
    github.folder.publish(SAMPLE, 'v1.0.0', { [spy.fileName]: spy.archive });
    const { send, install } = await startStore(github);
    await install();
    await send('GET', '/integrations');
    await send('GET', '/store');
    expect(globalThis).not.toHaveProperty('storeImported');
    await send('PATCH', `/integrations/${ID}`, { enabled: true });
    expect(globalThis).toHaveProperty('storeImported', true);
    delete (globalThis as { storeImported?: boolean }).storeImported;
  });

  it('forgets a preview that is cancelled, too old, or one of too many', async () => {
    const github = await startGitHub();
    const { send, preview, path } = await startStore(github);
    const { id } = await preview();
    const temporary = () => readdirSync(join(path, '.tmp'));
    expect(temporary()).toEqual([id]);
    expect((await send('DELETE', `/store/previews/${id}`)).status).toBe(204);
    expect(temporary()).toEqual([]);
    const all: string[] = [];
    for (let count = 0; count < 7; count += 1) all.push((await preview()).id);
    await vi.waitFor(() => expect(temporary().sort()).toEqual(all.slice(2).sort()));

    const hasty = await startStore(github, {}, { previewLifetimeMs: 30 });
    const short = await hasty.preview();
    await vi.waitFor(() => expect(readdirSync(join(hasty.path, '.tmp'))).toEqual([]));
    expect(await hasty.send('POST', `/store/previews/${short.id}/confirm`, { sha256: short.sha256 })).toMatchObject(error(404, 'unknown_preview'));
  });

  it('downloads one thing at a time', async () => {
    const github = await startGitHub();
    const { send, server } = await startStore(github);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    github.fake.intercept = (path, response) => {
      if (!path.startsWith('/assets/')) return false;
      void held.then(() => response.writeHead(200).end(github.packed['1.0.0'].archive));
      return true;
    };
    const first = send('POST', '/store/previews', { id: ID });
    await vi.waitFor(() => expect(server.state.read('store')).toMatchObject({ 'download.repository': SAMPLE }));
    expect(await send('POST', '/store/previews', { repository: SAMPLE })).toMatchObject(error(409, 'store_busy'));
    release();
    await first;
    expect(server.state.read('store')).toMatchObject({ 'download.repository': null, 'download.received': null });
  });
});

describe('what is refused', () => {
  const NAME = toArchiveName('bad', '1.0.0');

  it('every bad archive, leaving nothing behind and nothing outside', async () => {
    const github = await startGitHub();
    const { send, path, data } = await startStore(github);
    for (const [name, { code, archive }] of Object.entries(BAD_ARCHIVES)) {
      github.folder.publish('nexum-attacks/one', 'v1.0.0', { [NAME]: archive() });
      const answer = await send('POST', '/store/previews', { repository: 'nexum-attacks/one' });
      expect(answer, name).toMatchObject(error(422, code));
    }
    expect(readdirSync(join(path, '.tmp'))).toEqual([]);
    expect(readdirSync(path)).toEqual(['.tmp']);
    expect(readdirSync(data)).toEqual(['integrations']);
  }, 60_000);

  it('a repository without what is needed', async () => {
    const github = await startGitHub();
    await writeSamples(github.folder.path);
    const { send } = await startStore(github);
    const ask = (name: string) => send('POST', '/store/previews', { repository: `nexum-attacks/${name}` });
    for (const [name, status, code] of [
      ['wrong-digest', 422, 'digest_mismatch'],
      ['redirected-away', 502, 'address_not_allowed'],
      ['official-id', 422, 'reserved_id'],
      ['no-archive', 409, 'no_archive'],
      ['two-archives', 409, 'several_archives'],
      ['other-tag', 422, 'version_mismatch'],
      ['no-release', 409, 'no_release'],
      ['moved', 409, 'repository_moved'],
      ['nobody', 404, 'unknown_repository'],
      // The list has this repository under another id.
      ['says-official', 422, 'id_mismatch'],
    ] as const) {
      expect(await ask(name), name).toMatchObject(error(status, code));
    }
    expect(await send('POST', '/store/previews', { repository: 'https://example.com/a/b' })).toMatchObject(error(400, 'invalid_repository'));
    expect(await send('POST', '/store/previews', { id: 'virtual' })).toMatchObject(error(409, 'official_integration'));
    expect(await send('POST', '/store/previews', { id: 'nope' })).toMatchObject(error(404, 'unknown_integration'));
    for (const body of [{}, { id: ID, repository: SAMPLE }, { repository: 'a'.repeat(201) }, { url: 'https://github.com/a/b' }, { id: 5 }]) {
      expect(await send('POST', '/store/previews', body), JSON.stringify(body)).toMatchObject(error(400, 'invalid_request'));
    }
  }, 60_000);

  it('an archive that is not the one the list pins', async () => {
    const github = await startGitHub();
    const list = (digest: string) =>
      github.folder.write('index.json', { schemaVersion: 1, integrations: [{ id: ID, repository: SAMPLE, name: 'Sample', digests: { '1.0.0': `sha256:${digest}` } }] });
    list('0'.repeat(64));
    // Neither by its id nor by its address.
    const first = await startStore(github);
    expect(await first.send('POST', '/store/previews', { id: ID })).toMatchObject(error(422, 'digest_mismatch'));
    expect(await first.send('POST', '/store/previews', { repository: SAMPLE.toUpperCase() })).toMatchObject(error(422, 'digest_mismatch'));
    list(github.packed['1.0.0'].sha256);
    const second = await startStore(github);
    expect(await second.preview()).toMatchObject({ checkedAgainst: ['index', 'github'] });
  });

  it('to be called official, or to take the place of another repository', async () => {
    const github = await startGitHub();
    const { send, install, preview } = await startStore(github);
    const manifest = { ...MANIFEST, id: ID, name: 'Impostor', version: '3.0.0', official: true };
    const other = 'someone/else';
    github.folder.publish(other, 'v3.0.0', { [toArchiveName(ID, '3.0.0')]: gzipSync(createTar(toEntries(manifest))) });
    // Before anything is installed it can be, and it is said that the list has another one.
    expect(await preview({ repository: other })).toMatchObject({ listed: false, listedRepository: SAMPLE });
    await install();
    expect(await send('POST', '/store/previews', { repository: other })).toMatchObject(error(409, 'other_repository'));

    await send('DELETE', `/store/integrations/${ID}`);
    expect(await install({ repository: other })).toMatchObject({ source: 'address', repository: other });
    expect((await send('GET', '/integrations')).body).toContainEqual(expect.objectContaining({ id: ID, official: false }));
  });
});

describe('updating', () => {
  it('goes to the new version without a restart, and back', async () => {
    const github = await startGitHub();
    const { server, send, install, preview, read, path } = await startStore(github);
    await install();
    const { device, entry } = await addWave(send);
    const describe = async () => {
      const { body } = await send('GET', `/devices/${device}`);
      const { capabilities, available, revision } = body as { capabilities: { name: string }[]; available: boolean; revision: string };
      return { names: capabilities.map(({ name }) => name), available, revision };
    };
    const command = (capability: string, value: unknown) => send('POST', `/devices/${device}/commands`, { capability, value });
    const first = await describe();
    expect(first).toMatchObject({ names: ['Strength', 'Light', 'Jammed button'], available: true });
    // An error made by the copy of the SDK an integration brings is still a refusal.
    expect((await command('button', null)).body).toMatchObject({ error: { code: 'command_refused', refusal: { code: 'jammed' } } });
    await command('strength', 4);
    await send('PATCH', `/devices/${device}`, { name: 'Bedroom' });

    github.release('2.0.0');
    const shown = await preview();
    expect(shown).toMatchObject({ action: 'update', installedVersion: '1.0.0', enabled: true, entries: 1 });
    const updated = await send('POST', `/store/previews/${shown.id}/confirm`, { sha256: shown.sha256 });
    expect(updated).toMatchObject({ status: 200, body: { version: '2.0.0', previousVersion: '1.0.0', enabled: true, updateAvailable: false } });
    const second = await describe();
    expect(second).toMatchObject({ names: ['Intensity', 'Speed', 'Light', 'Button'], available: true });
    expect(second.revision).not.toBe(first.revision);
    expect((await send('GET', `/devices/${device}`)).body.name).toBe('Bedroom');
    expect((await send('GET', `/devices/${device}/state`)).body).not.toMatchObject({ 'capability.strength': 4 });
    expect((await command('button', null)).status).toBeLessThan(300);
    const { data } = server.storage.entries.list().find(({ id }) => id === entry)!;
    expect(data).toEqual({ label: 'Mine' });
    expect(foldersOf(path)).toHaveLength(2);

    // The first version does not read what the second wrote: it gets what it had.
    expect(await send('POST', `/store/integrations/${ID}/go-back`, { version: '0.9.0' })).toMatchObject(error(409, 'no_previous_version'));
    const back = await send('POST', `/store/integrations/${ID}/go-back`, { version: '1.0.0' });
    expect(back, JSON.stringify(back.body)).toMatchObject({ status: 200, body: { version: '1.0.0', previousVersion: '2.0.0', updateAvailable: true } });
    expect((await describe()).names).toEqual(['Strength', 'Light', 'Jammed button']);
    expect(server.storage.entries.list()[0]!.data).toEqual({ name: 'Mine' });
    // Again to the second, whose folder is that of the previous version.
    await install();
    expect((await describe()).names).toContain('Intensity');
    expect(await read()).toMatchObject({ version: '2.0.0', previousVersion: '1.0.0' });
  });

  it('keeps one previous version', async () => {
    const github = await startGitHub();
    const { install, path } = await startStore(github);
    await install();
    const release = async (version: string) => {
      const packed = await packSample('1.0.0', { manifest: { ...MANIFEST, id: ID, version } });
      github.folder.publish(SAMPLE, packed.tag, { [packed.fileName]: packed.archive });
      await install();
      return packed;
    };
    const second = await release('1.1.0');
    const third = await release('1.2.0-beta.1');
    expect(foldersOf(path)).toEqual([folderName(second), folderName(third)].sort());
    // Older than what is there: only coming back leads to it.
    github.release('1.0.0');
  });

  it.each([
    ['does not load', `throw new Error('Broken on purpose');`, 'Broken on purpose'],
    ['is no integration', `export default {};`, ''],
    ['refuses the stored entries', `export default { createFlow: () => ({}), parseEntry: () => { throw new Error('Unknown entry'); }, setup: () => {} };`, 'Unknown entry'],
    [
      'fails to start',
      `export default { createFlow: () => ({}), parseEntry: (data) => data, setup: ({ saveData, addDevice }) => {
        saveData({ ruined: true });
        addDevice({ key: 'new', name: 'New', attributes: [], capabilities: [] }, { send: async () => 'sent' });
        throw new Error('Cannot start');
      } };`,
      'Cannot start',
    ],
  ])('stays with the present version when the new one %s', async (_name, code, message) => {
    const github = await startGitHub();
    const { server, send, install, preview, read, path } = await startStore(github);
    await install();
    const { device } = await addWave(send);
    const bad = await packSample('1.0.0', { manifest: { ...MANIFEST, id: ID, version: '1.1.0' }, code });
    github.folder.publish(SAMPLE, bad.tag, { [bad.fileName]: bad.archive });
    const { id, sha256 } = await preview();
    const answer = await send('POST', `/store/previews/${id}/confirm`, { sha256 });
    expect(answer).toMatchObject(error(502, 'update_failed'));
    expect(answer.body.error.message).toContain(message);
    expect(await read()).toMatchObject({ version: '1.0.0', previousVersion: null, enabled: true, error: null, failure: { version: '1.1.0' } });
    expect((await send('GET', '/devices')).body).toMatchObject([{ id: device, available: true }]);
    expect((await send('POST', `/devices/${device}/commands`, { capability: 'strength', value: 2 })).status).toBeLessThan(300);
    expect(server.storage.entries.list()).toMatchObject([{ data: { name: 'Mine' } }]);
    expect(foldersOf(path)).toEqual([folderName(github.packed['1.0.0'])]);
  });

  it('makes devices safe first, and never releases the general stop', async () => {
    const github = await startGitHub();
    const { server, send, install } = await startStore(github);
    await install();
    const { device } = await addWave(send);
    await send('POST', `/devices/${device}/commands`, { capability: 'strength', value: 5 });
    await send('POST', '/safety/stop');
    const isStopped = async () => (await send('GET', '/safety')).body.active as boolean;
    expect(await isStopped()).toBe(true);
    const refused = () => send('POST', `/devices/${device}/commands`, { capability: 'strength', value: 5 });
    const before = await refused();
    expect(before.status).toBeGreaterThanOrEqual(400);

    github.release('2.0.0');
    await install();
    expect(await isStopped()).toBe(true);
    expect(await refused()).toMatchObject({ status: before.status, body: { error: { code: before.body.error.code } } });
    await send('POST', `/store/integrations/${ID}/go-back`, { version: '1.0.0' });
    expect(await refused()).toMatchObject({ status: before.status });
    await send('DELETE', `/store/integrations/${ID}`);
    await install();
    await send('PATCH', `/integrations/${ID}`, { enabled: true });
    expect(await isStopped()).toBe(true);
    expect(await refused()).toMatchObject({ status: before.status });
    expect(server.state.read(`device/${device}`)).toMatchObject({ 'capability.strength': 0 });
  });

  it('ends the flows of the version that goes', async () => {
    const github = await startGitHub();
    const { send, install } = await startStore(github);
    await install();
    await addWave(send);
    const { id } = (await send('POST', '/flows', { integration: ID })).body;
    github.release('2.0.0');
    await install();
    expect((await send('GET', `/flows/${id}`)).status).toBe(404);
  });

  it('serves the cards of the version that is there', async () => {
    const github = await startGitHub();
    github.release('2.0.0');
    const { send, install } = await startStore(github);
    await install();
    const { device } = await addWave(send);
    const { cards } = (await send('GET', `/devices/${device}`)).body as { cards: { module?: string }[] };
    const { module } = cards.find((card) => card.module)!;
    expect(module).toContain(github.packed['2.0.0'].sha256.slice(0, 16));
    const file = await send('GET', module!.replace('/api/v1', '')).catch((reason: unknown) => reason);
    // It is JavaScript: the helper only fails to read it as JSON.
    expect(file).toBeInstanceOf(SyntaxError);
    // Texts were read before: they are those of what is there now.
    expect(JSON.stringify((await send('GET', '/translations/fr')).body)).toContain('Vague d’essai');
    await send('DELETE', `/store/integrations/${ID}`);
    expect(JSON.stringify((await send('GET', '/translations/fr')).body)).not.toContain('Vague d’essai');
  });

  it('loads other code published under the same version number', async () => {
    const github = await startGitHub();
    const { send, install } = await startStore(github);
    await install();
    await addWave(send);
    await send('DELETE', `/store/integrations/${ID}?entries=forget`);
    const code = `export default { createFlow: () => ({ start: () => ({ type: 'create', title: 'Other', data: {} }) }), parseEntry: (data) => data,
      setup: ({ addDevice }) => { addDevice({ key: 'x', name: 'Other code', attributes: [], capabilities: [] }, { send: async () => 'sent' }); } };`;
    const other = await packSample('1.0.0', { code });
    github.folder.publish(SAMPLE, other.tag, { [other.fileName]: other.archive });
    await install();
    await send('PATCH', `/integrations/${ID}`, { enabled: true });
    await send('POST', '/flows', { integration: ID });
    expect((await send('GET', '/devices')).body).toMatchObject([{ name: 'Other code' }]);
  });
});

describe('removing', () => {
  it('keeps devices for the day it comes back', async () => {
    const github = await startGitHub();
    const { server, send, install, read, path } = await startStore(github);
    await install();
    const { device } = await addWave(send);
    await send('PATCH', `/devices/${device}`, { name: 'Bedroom' });
    const answer = await send('DELETE', `/store/integrations/${ID}`);
    expect(answer.status).toBe(200);
    expect(foldersOf(path)).toEqual([]);
    expect(await read()).toMatchObject({ source: 'listed', version: null, enabled: false, entries: 1 });
    expect((await send('GET', '/devices')).body).toEqual([]);
    expect((await send('GET', '/entries')).body).toMatchObject([{ status: 'failed', error: 'This integration is not installed' }]);
    expect((await send('GET', '/integrations')).body).not.toContainEqual(expect.objectContaining({ id: ID }));
    expect(server.storage.devices.listForEntry(server.storage.entries.list()[0]!.id)).toHaveLength(1);
    expect(await send('DELETE', `/store/integrations/${ID}`)).toMatchObject(error(404, 'unknown_integration'));
    expect(await send('POST', `/store/integrations/${ID}/go-back`, { version: '1.0.0' })).toMatchObject(error(404, 'unknown_integration'));

    expect(await install()).toMatchObject({ enabled: false, entries: 1 });
    await send('PATCH', `/integrations/${ID}`, { enabled: true });
    expect((await send('GET', '/devices')).body).toMatchObject([{ id: device, name: 'Bedroom', available: true }]);
  });

  it('happens once: one change at a time', async () => {
    const github = await startGitHub();
    const { send, install } = await startStore(github);
    await install();
    await addWave(send);
    const answers = await Promise.all([1, 2].map(() => send('DELETE', `/store/integrations/${ID}`)));
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(answers.find(({ status }) => status === 409)).toMatchObject(error(409, 'operation_in_progress'));
  });

  it('can forget everything', async () => {
    const github = await startGitHub();
    const { server, send, install, read } = await startStore(github);
    await install();
    await addWave(send);
    expect(await send('DELETE', `/store/integrations/${ID}?entries=both`)).toMatchObject(error(400, 'invalid_request'));
    expect((await send('DELETE', `/store/integrations/${ID}?entries=forget`)).status).toBe(200);
    expect(server.storage.entries.list()).toEqual([]);
    expect(server.storage.community.list()).toEqual([]);
    expect(await read()).toMatchObject({ version: null, entries: 0 });
    expect(await send('DELETE', '/store/integrations/virtual')).toMatchObject(error(409, 'official_integration'));
    expect(await send('POST', '/store/integrations/virtual/go-back', { version: '1.0.0' })).toMatchObject(error(409, 'official_integration'));
  });

  it('says so when another repository takes the devices over', async () => {
    const github = await startGitHub();
    const { send, install, preview } = await startStore(github);
    await install();
    await addWave(send);
    await send('DELETE', `/store/integrations/${ID}`);
    github.folder.publish('someone/else', 'v1.0.0', { [github.packed['1.0.0'].fileName]: github.packed['1.0.0'].archive });
    expect(await preview({ repository: 'someone/else' })).toMatchObject({ formerRepository: SAMPLE, entries: 1, listedRepository: SAMPLE });
  });
});

describe('at start', () => {
  /** What a first server leaves: the sample installed, enabled, with a device. */
  async function prepare(update = false) {
    const github = await startGitHub();
    const storage = openSqliteStorage(':memory:');
    onTestFinished(() => storage.close());
    const first = await startStore(github, { storage });
    await first.install();
    const { device } = await addWave(first.send);
    if (update) {
      github.release('2.0.0');
      await first.install();
    }
    const again = async (options: Partial<ServerOptions> & { store?: never } = {}) => {
      await first.server.app.close();
      return startStore(github, { storage, data: first.data, cookie: first.cookie, ...options });
    };
    return { github, storage, device, first, again };
  }

  it('everything installed works without GitHub', async () => {
    const { github, device, again } = await prepare();
    github.folder.write('control.json', { offline: true });
    const { server, send, read } = await again();
    await server.integrations.settled();
    expect((await send('GET', '/devices')).body).toMatchObject([{ id: device, available: true }]);
    await send('GET', '/store');
    await server.store.settled();
    expect((await send('GET', '/store')).body).toMatchObject({ index: { state: 'unreachable', readAt: expect.any(String) } });
    expect(await read()).toMatchObject({ source: 'listed', version: '1.0.0', checkError: 'github_unreachable' });
    expect(await send('POST', '/store/previews', { id: ID })).toMatchObject(error(502, 'github_unreachable'));
  });

  it('leftovers of an interruption are cleaned, and what is unknown is left alone', async () => {
    const { first, again, github } = await prepare(true);
    for (const folder of ['.tmp/half', `${ID}/3.0.0_0123456789abcdef`, 'by_hand/1.0.0']) {
      mkdirSync(join(first.path, folder), { recursive: true });
      writeFileSync(join(first.path, folder, 'file'), 'x');
    }
    const { path } = await again();
    expect(existsSync(join(path, '.tmp'))).toBe(false);
    expect(foldersOf(path)).toEqual([folderName(github.packed['1.0.0']), folderName(github.packed['2.0.0'])]);
    expect(existsSync(join(path, 'by_hand', '1.0.0', 'file'))).toBe(true);
  });

  it.each([
    ['files_missing', (folder: string) => rmSync(join(folder, 'dist'), { recursive: true })],
    ['files_missing', (folder: string) => rmSync(folder, { recursive: true })],
    ['bad_manifest', (folder: string) => writeFileSync(join(folder, 'manifest.json'), '{')],
    ['bad_manifest', (folder: string) => writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ ...MANIFEST, id: 'virtual' }))],
    ['incompatible_sdk', (folder: string) => writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ ...MANIFEST, id: ID, apiVersion: 2 }))],
  ] as const)('one that is broken (%s) is reported, not loaded, and can be repaired', async (code, damage) => {
    const { github, first, again, device } = await prepare();
    damage(join(first.path, ID, folderName(github.packed['1.0.0'])));
    const { send, read, install, preview, server } = await again();
    expect(await read()).toMatchObject({ version: '1.0.0', broken: { code }, enabled: true, entries: 1 });
    expect(server.state.read('store')).toMatchObject({ [`item.${ID}.broken`]: code });
    expect((await send('GET', '/integrations')).body).not.toContainEqual(expect.objectContaining({ id: ID }));
    expect(await preview()).toMatchObject({ action: 'repair', installedVersion: '1.0.0', enabled: true });
    expect(await install()).toMatchObject({ version: '1.0.0', broken: null, enabled: true, previousVersion: null });
    expect((await send('GET', '/devices')).body).toMatchObject([{ id: device, available: true }]);
  });

  it('one that is broken can go back to the version before, or be removed', async () => {
    const { github, first, again, device } = await prepare(true);
    rmSync(join(first.path, ID, folderName(github.packed['2.0.0']), 'dist'), { recursive: true });
    const { send, read, path } = await again();
    expect(await read()).toMatchObject({ broken: { code: 'files_missing' }, previousVersion: '1.0.0' });
    const back = await send('POST', `/store/integrations/${ID}/go-back`, { version: '1.0.0' });
    expect(back.body).toMatchObject({ version: '1.0.0', previousVersion: null, broken: null, enabled: true });
    expect(foldersOf(path)).toEqual([folderName(github.packed['1.0.0'])]);
    // The data written by the second version is not that of the first.
    expect((await send('GET', '/devices')).body).toMatchObject([{ id: device }]);
  });

  it('an official integration that comes with the same id wins', async () => {
    const { again, first } = await prepare();
    // The sample, now with the server.
    const shipped = join(makeFolder(), 'shipped');
    mkdirSync(join(shipped, ID, 'dist'), { recursive: true });
    writeFileSync(join(shipped, ID, 'manifest.json'), JSON.stringify({ ...MANIFEST, id: ID, name: 'Now official', official: true, version: '9.0.0' }));
    const { send, read, path } = await again({ integrationsPath: shipped });
    expect(await read()).toMatchObject({ source: 'official', name: 'Now official', version: '9.0.0', broken: { code: 'reserved_id' } });
    expect(await send('POST', '/store/previews', { repository: SAMPLE })).toMatchObject(error(422, 'reserved_id'));
    expect(await send('POST', `/store/integrations/${ID}/go-back`, { version: '1.0.0' })).toMatchObject(error(409, 'official_integration'));
    expect(first.path).toBe(path);
    expect((await send('DELETE', `/store/integrations/${ID}`)).status).toBe(200);
    expect(foldersOf(path)).toEqual([]);
    expect(await read()).toMatchObject({ source: 'official', broken: null, entries: 1 });
  });
});

describe('looking for later versions', () => {
  const requestsTo = (github: GitHub, end: string) => github.fake.requests.filter(({ path }) => path.endsWith(end));

  it('tells what is new, without installing it', async () => {
    const github = await startGitHub();
    const { server, send, install, read } = await startStore(github);
    await install();
    github.release('2.0.0');
    expect(await read()).toMatchObject({ updateAvailable: false });
    await server.store.settled();
    const answer = await send('POST', '/store/check');
    expect(answer.status).toBe(202);
    await server.store.settled();
    expect(await read()).toMatchObject({ version: '1.0.0', availableVersion: '2.0.0', updateAvailable: true, checkError: null });
    expect((await send('GET', '/store')).body).toMatchObject({ updates: 1, checks: { automatic: true, running: false, checkedAt: expect.any(String) } });
    expect(server.state.read('store')).toMatchObject({ updates: 1, [`item.${ID}.update`]: true, [`item.${ID}.available`]: '2.0.0' });
    // Asked again too soon: what is known is new enough.
    const count = github.fake.requests.length;
    await send('POST', '/store/check');
    await server.store.settled();
    expect(github.fake.requests).toHaveLength(count);
  });

  it('asks only for what changed, and remembers across a restart', async () => {
    const github = await startGitHub();
    const storage = openSqliteStorage(':memory:');
    onTestFinished(() => storage.close());
    const first = await startStore(github, { storage });
    await first.install();
    await first.send('GET', '/store');
    await first.server.store.settled();
    await first.server.app.close();

    github.fake.requests.length = 0;
    const second = await startStore(github, { storage, data: first.data, cookie: first.cookie });
    // Read an hour ago at most: nothing is asked.
    expect((await second.send('GET', '/store')).body).toMatchObject({ checks: { running: false, checkedAt: expect.any(String) } });
    expect(github.fake.requests).toEqual([]);
    await second.send('POST', '/store/check');
    await second.server.store.settled();
    expect(requestsTo(github, 'index.json')[0]!.headers['if-none-match']).toMatch(/^W\//);
    expect(requestsTo(github, '/latest')[0]!.headers['if-none-match']).toMatch(/^W\//);
    expect((await second.send('GET', '/store')).body).toMatchObject({ index: { state: 'ok' } });
    expect(await second.read()).toMatchObject({ availableVersion: '1.0.0', updateAvailable: false });
  });

  it('happens once a day by itself, only when something is installed and nobody turned it off', async () => {
    const github = await startGitHub();
    const { server, send, install } = await startStore(github, {}, { timers: { tickMs: 10, dailyMs: 80, staleMs: 5 } });
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    await pause(60);
    expect(github.fake.requests).toEqual([]);
    await install();
    github.release('2.0.0');
    await vi.waitFor(() => expect(server.state.read('store')).toMatchObject({ updates: 1 }));
    await send('PATCH', '/store/settings', { automaticCheck: false });
    await server.store.settled();
    const count = github.fake.requests.length;
    await pause(150);
    expect(github.fake.requests).toHaveLength(count);
    expect((await send('PATCH', '/store/settings', { automaticCheck: true })).body).toMatchObject({ checks: { automatic: true } });
  });

  it('stops when GitHub asks to wait, and says until when', async () => {
    const github = await startGitHub();
    const { server, send, install } = await startStore(github);
    await install();
    github.folder.write('control.json', { rateLimited: true });
    await send('POST', '/store/check');
    await server.store.settled();
    const { checks } = (await send('GET', '/store')).body as StoreState;
    expect(Date.parse(checks.rateLimitedUntil!)).toBeGreaterThan(Date.now() + 50_000);
    expect(checks.checkedAt).toBeNull();
    const count = github.fake.requests.length;
    expect(await send('POST', '/store/previews', { repository: SAMPLE })).toMatchObject(error(503, 'rate_limited'));
    await send('POST', '/store/check');
    expect(github.fake.requests).toHaveLength(count);
  });

  // One test each: together they came close to the time a test may take.
  it.each([
    ['gone', undefined, 'unreachable'],
    ['not JSON', '<html>', 'invalid'],
    ['for a later server', '{"schemaVersion":2}', 'unsupported'],
    ['too large', ' '.repeat(1024 * 1024 + 1), 'invalid'],
  ] as const)('keeps the last good list when the index is %s', async (_case, content, state) => {
    const github = await startGitHub();
    const storage = openSqliteStorage(':memory:');
    onTestFinished(() => storage.close());
    const first = await startStore(github, { storage });
    await first.send('GET', '/store');
    await first.server.store.settled();
    expect((await first.send('GET', '/store')).body).toMatchObject({ index: { state: 'ok', ignored: 0, source: INDEX } });
    await first.server.app.close();

    if (content === undefined) rmSync(join(github.folder.path, 'index.json'));
    else github.folder.write('index.json', content);
    const second = await startStore(github, { storage, data: first.data, cookie: first.cookie });
    await second.send('POST', '/store/check');
    await second.server.store.settled();
    expect((await second.send('GET', '/store')).body).toMatchObject({ index: { state, readAt: expect.any(String) } });
    expect(await second.read()).toMatchObject({ source: 'listed', repository: SAMPLE });
  });

  it('shows the integrations of the server even if the index was never there', async () => {
    const github = await startGitHub();
    rmSync(join(github.folder.path, 'index.json'));
    const { server, send } = await startStore(github);
    await send('GET', '/store');
    await server.store.settled();
    const { body } = await send('GET', '/store');
    expect(body.index).toMatchObject({ state: 'unreachable', readAt: null });
    expect(body.integrations).toContainEqual(expect.objectContaining({ id: 'virtual', source: 'official', repository: null }));
  });

  it('tells where to report a bug, whether it is installed or not', async () => {
    const github = await startGitHub();
    const { server, send, install, read } = await startStore(github);
    await send('GET', '/store');
    await server.store.settled();
    const issuesUrl = `https://github.com/${SAMPLE}/issues`;
    expect(await read()).toMatchObject({ version: null, issuesUrl });
    expect(await install()).toMatchObject({ version: '1.0.0', issuesUrl });
    expect(await read('virtual')).toMatchObject({ source: 'official', issuesUrl: 'https://github.com/rubtatex/nexum-plus/issues' });
    // What the data holds is not trusted either.
    server.store.close();
    const { storage } = server;
    storage.community.save({ ...storage.community.get(ID)!, repository: 'https://evil.example/a' });
    expect(await read()).toMatchObject({ version: '1.0.0', issuesUrl: null });
  });

  it('never leaves this process unless an address is given', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    onTestFinished(() => spy.mockRestore());
    const server = await startTestServer();
    const send = browser(server, (await onboard(server)).cookie);
    await send('GET', '/store');
    await send('POST', '/store/check');
    expect(await send('POST', '/store/previews', { repository: 'a/b' })).toMatchObject(error(502, 'github_unreachable'));
    expect(spy).not.toHaveBeenCalled();
  });

  it('says nothing of this server to GitHub', async () => {
    const github = await startGitHub();
    const { server, send, install } = await startStore(github);
    await install();
    await send('GET', '/store');
    await server.store.settled();
    const names = new Set(github.fake.requests.flatMap(({ headers }) => Object.keys(headers)));
    expect([...names].sort()).toEqual(
      ['accept', 'accept-encoding', 'accept-language', 'cache-control', 'connection', 'host', 'if-none-match', 'pragma', 'sec-fetch-mode', 'user-agent', 'x-github-api-version'].filter((name) => names.has(name)),
    );
    expect(github.fake.requests.every(({ headers }) => /^nexum-plus\/[\w.-]+$/.test(headers['user-agent'] ?? ''))).toBe(true);
  });
});

describe('who may', () => {
  const CHANGES = [
    ['POST', '/store/previews', { id: ID }],
    ['POST', '/store/previews/x/confirm', { sha256: '0'.repeat(64) }],
    ['DELETE', '/store/previews/x', undefined],
    ['POST', `/store/integrations/${ID}/go-back`, { version: '1.0.0' }],
    ['DELETE', `/store/integrations/${ID}`, undefined],
    ['POST', '/store/check', undefined],
    ['PATCH', '/store/settings', { automaticCheck: false }],
  ] as const;

  it('install: administrators, from a session', async () => {
    const github = await startGitHub();
    const { server, send, cookie } = await startStore(github);
    const { body: me } = await send('GET', '/auth/me');
    expect(me.permissions).toContain('integrations.install');
    const roles = (await send('GET', '/roles')).body as { id: string; permissions: Permission[] }[];
    expect(roles.filter(({ permissions }) => permissions.includes('integrations.install')).map(({ id }) => id)).toEqual(['admin']);

    const role = await send('POST', '/roles', { name: 'Handy', permissions: ['integrations.manage', 'devices.view'] });
    const handy = browser(server, (await signInAs(server, role.body.id, 'handy')).cookie);
    expect((await handy('GET', '/store')).status).toBe(200);
    const guest = browser(server, (await signInAs(server, 'viewer')).cookie);
    expect(await guest('GET', '/store')).toMatchObject(error(403, 'forbidden'));
    // Whoever may install but not see.
    const blind = await send('POST', '/roles', { name: 'Blind', permissions: ['integrations.install'] });
    const blindly = browser(server, (await signInAs(server, blind.body.id, 'blind')).cookie);
    const anyone = browser(server);
    for (const [method, path, body] of CHANGES) {
      expect(await handy(method, path, body), path).toMatchObject(error(403, 'forbidden'));
      expect(await blindly(method, path, body), path).toMatchObject(error(403, 'forbidden'));
      expect((await anyone(method, path, body)).status, path).toBe(401);
    }

    const made = await send('POST', '/auth/tokens', { kind: 'api', name: 'script', permissions: API_PERMISSIONS });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const token = withToken(server, made.body.token);
    expect((await token('GET', '/store')).status).toBe(200);
    for (const [method, path, body] of CHANGES) {
      expect(await token(method, path, body), path).toMatchObject(error(403, 'token_not_allowed'));
    }
    expect(cookie).toBeTruthy();
    expect(github.fake.requests.filter(({ path }) => path.startsWith('/web'))).toEqual([]);
  });

  it('change it: nobody kept from its devices', async () => {
    const github = await startGitHub();
    const { server, send, install } = await startStore(github);
    await install();
    const { device } = await addWave(send);
    const second = await signInAs(server, 'admin', 'second');
    const flow = await send('POST', '/flows', { integration: 'virtual' });
    expect(flow.status).toBe(409);
    const restricted = await send('PATCH', `/users/${second.id}`, { restrictions: { devices: [], maxSensitivity: null, ceilings: [] } });
    expect(restricted.status, JSON.stringify(restricted.body)).toBe(200);
    const as = browser(server, second.cookie);
    expect(await as('DELETE', `/store/integrations/${ID}`)).toMatchObject(error(403, 'device_not_allowed'));
    github.release('2.0.0');
    const { body } = await as('POST', '/store/previews', { id: ID });
    expect(await as('POST', `/store/previews/${body.id}/confirm`, { sha256: body.sha256 })).toMatchObject(error(403, 'device_not_allowed'));
    expect((await send('GET', '/devices')).body).toMatchObject([{ id: device, available: true }]);
  });

  it('follow the topic: those who see the integrations, with changes only', async () => {
    const github = await startGitHub();
    const { server, cookie, send, install } = await startStore(github);
    await server.app.listen({ port: 0, host: '127.0.0.1' });
    const guest = await connect(server, { cookie: (await signInAs(server, 'viewer')).cookie });
    guest.send({ id: 1, type: 'subscribe', topic: 'store' });
    expect(await guest.next()).toMatchObject({ id: 1, type: 'result', ok: false });

    const admin = await connect(server, { cookie });
    admin.send({ id: 1, type: 'subscribe', topic: 'store' });
    const until = async (key: string, value: unknown) => {
      for (;;) {
        const message = await admin.next();
        const values = (message.changes ?? message.state ?? {}) as Record<string, unknown>;
        if (values[key] === value) return values;
      }
    };
    const snapshot = await until('automaticCheck', true);
    expect(snapshot).toMatchObject({ updates: 0, checking: false, 'index.state': 'unread', 'item.virtual.source': 'official' });
    await install();
    await server.store.settled();
    const patch = await until(`item.${ID}.version`, '1.0.0');
    expect(patch).not.toHaveProperty('automaticCheck');
    expect(Object.keys(patch).some((key) => key.startsWith('item.virtual'))).toBe(false);
    await send('PATCH', '/store/settings', { automaticCheck: false });
    expect(Object.keys(await until('automaticCheck', false))).toEqual(['automaticCheck']);
  });
});

describe('the database', () => {
  it('gives the right to administrators of an existing server only', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db, MIGRATIONS.filter(({ version }) => version <= 8));
    db.exec(`INSERT INTO roles (id, name) VALUES ('own', 'Own'); INSERT INTO role_permissions VALUES ('own', 'integrations.manage')`);
    migrate(db, MIGRATIONS);
    const rows = db.prepare(`SELECT role_id FROM role_permissions WHERE permission = 'integrations.install'`).all();
    expect(rows).toMatchObject([{ role_id: 'admin' }]);
    db.close();
  });
});
