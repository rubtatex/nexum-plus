import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { createTar, type TarEntry } from '@nexumplus/sdk/pack';
import { pino } from 'pino';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ReturnPreview, UpdatePreview, UpdateState } from '../src/api/types.ts';
import type { ServerOptions } from '../src/server.ts';
import { openSqliteStorage } from '../src/storage/sqlite.ts';
import { toLocalGitHub } from '../src/store/github.ts';
import { Installation, noteFailedStart } from '../src/update/installation.ts';
import { startFakeGitHub } from './fake-github.ts';
import { FakeBox, FIXTURES, startWithBoxes, useBoxes } from './fake-integration.ts';
import { browser, connect, onboard, signInAs, startTestServer, withToken } from './helpers.ts';
import { HAS_BASH, makeFolder, REPOSITORY_ROOT, runBash, toShellPath, write, writeVersion } from './shell.ts';
import { GitHubFolder } from './store-samples.ts';
import { publishServer, SERVER } from './update-samples.ts';

// Each starts servers and writes real files, beside everything else that runs.
vi.setConfig({ testTimeout: 60_000 });

const error = (status: number, code: string) => ({ status, body: { error: { code } } });
const [owner = '', name = ''] = SERVER.split('/');
const RUN = toShellPath(join(REPOSITORY_ROOT, 'packaging/run'));

async function startGitHub() {
  const folder = new GitHubFolder(join(makeFolder(), 'github'));
  const fake = await startFakeGitHub(folder.path);
  onTestFinished(() => fake.close());
  return { fake, folder, publish: (release: Parameters<typeof publishServer>[1]) => publishServer(folder, release) };
}

/** A machine as the installer leaves it. Its server runs in the test; the start script is the real one. */
async function installMachine({ version: first = '1.0.0', layout = 1 } = {}) {
  const github = await startGitHub();
  const folder = makeFolder();
  const [versions, data] = [join(folder, 'versions'), join(folder, 'data')];
  mkdirSync(data);
  writeVersion(versions, first);
  write(join(versions, 'current'), `${first}\n`);
  let cookie: string | undefined;

  /** Starts the version that is current. */
  const boot = async (update: Partial<NonNullable<ServerOptions['update']>> = {}, options: Partial<ServerOptions> = {}, boxes: FakeBox[] = []) => {
    const version = readFileSync(join(versions, 'current'), 'utf8').trim();
    const storage = openSqliteStorage(join(data, 'nexum.db'));
    const log = pino({ level: 'silent' });
    const programPath = join(versions, version);
    const restart = vi.fn<() => void>();
    if (boxes.length > 0) useBoxes(...boxes);
    const server = await startTestServer({
      storage,
      integrationsPath: FIXTURES,
      store: { path: join(data, 'integrations'), github: toLocalGitHub(github.fake.origin), index: 'a/b/HEAD/index.json' },
      history: { path: join(data, 'history.db') },
      update: {
        version,
        repository: { owner, name },
        installation: Installation.find({ versionsPath: versions, dataPath: data, programPath, version, layout, log }),
        dataPath: data,
        restart,
        architecture: 'arm64',
        restartDelayMs: 0,
        probe: async () => 'v26.15.1',
        timers: { firstMs: 3_600_000 },
        ...update,
      },
      ...options,
    });
    let isClosed = false;
    /** As `main.ts` does. */
    const stop = async () => {
      if (isClosed) return;
      isClosed = true;
      await server.app.close();
      await server.update.commit();
      storage.close();
    };
    onTestFinished(stop);
    cookie ??= (await onboard(server)).cookie;
    const send = browser(server, cookie);
    const read = async () => (await send('GET', '/system/update')).body as UpdateState;
    const preview = async (body: object = {}) => {
      const answer = await send('POST', '/system/update/previews', body);
      expect(answer, JSON.stringify(answer.body)).toMatchObject({ status: 201 });
      return answer.body as UpdatePreview;
    };
    const confirm = ({ id, sha256 }: UpdatePreview) => send('POST', `/system/update/previews/${id}/confirm`, { sha256 });
    const isRestarted = () => vi.waitFor(() => expect(restart).toHaveBeenCalledOnce());
    const settle = () => new Promise<void>((resolve) => server.update.confirmStart(resolve, 0));
    return { server, storage, send, read, preview, confirm, stop, restart, isRestarted, settle, version };
  };
  /** Starts it through the start script: only what is in the versions runs, not the server of the test. */
  const startScript = () =>
    runBash([RUN], { NEXUM_VERSIONS_PATH: toShellPath(versions), NEXUM_DATA_PATH: toShellPath(data), NEXUM_CONFIRM_SECONDS: '20', NEXUM_PAUSE_SECONDS: '0' });
  return { github, versions, data, boot, startScript, mark: join(data, 'updates/pending') };
}

type Machine = Awaited<ReturnType<typeof installMachine>>;

/** From a published release to the moment the service would start again. */
async function updateTo(machine: Machine, version: string, main?: string) {
  machine.github.publish({ version, ...(main && { main }) });
  const running = await machine.boot();
  await running.settle();
  expect((await running.confirm(await running.preview())).status).toBe(202);
  await running.isRestarted();
  await running.stop();
}

describe('looking for a later version', () => {
  it('asks GitHub, sends nothing about this server, and tells what there is', async () => {
    const machine = await installMachine();
    machine.github.publish({ version: '1.2.0', release: { body: '## New\n\u202eevil <script>alert(1)</script>\u0000', published_at: '2026-12-20T10:00:00Z' } });
    const { send, server, read } = await machine.boot();
    expect(await read()).toMatchObject({ version: '1.0.0', installation: 'installer', available: null, checks: { automatic: true, checkedAt: null } });
    expect(await send('POST', '/system/update/check')).toMatchObject({ status: 202, body: { checks: { running: true } } });
    await server.update.settled();
    const { available } = await read();
    expect(available).toMatchObject({ version: '1.2.0', next: '1.2.0', obstacle: null, publishedAt: '2026-12-20T10:00:00.000Z', size: expect.any(Number) });
    expect(available!.notes).toContain('<script>');
    for (const hidden of ['\u202e', '\u0000']) expect(available!.notes).not.toContain(hidden);
    expect(server.state.read('system/update')).toMatchObject({ available: '1.2.0', next: '1.2.0', checking: false });
    for (const { path, headers } of machine.github.fake.requests) {
      expect(path).toContain(SERVER);
      expect(JSON.stringify(headers)).not.toMatch(/1\.0\.0|win32|linux|arm64/i);
    }
  });

  it('happens by itself, once a day, unless it is turned off', async () => {
    const machine = await installMachine();
    machine.github.publish({ version: '1.2.0' });
    const timers = { firstMs: 1, tickMs: 5 };
    const { send, server, stop, read } = await machine.boot({ timers });
    await vi.waitFor(async () => expect((await read()).available?.version).toBe('1.2.0'));
    const { length } = machine.github.fake.requests;
    await sleep(50);
    expect(machine.github.fake.requests).toHaveLength(length);
    expect(await send('PATCH', '/system/update/settings', { automaticCheck: false })).toMatchObject({ status: 200, body: { checks: { automatic: false } } });
    server.storage.settings.set('unrelated', 1);
    await stop();
    const again = await machine.boot({ timers: { ...timers, dailyMs: 0, retryMs: 0 } });
    await sleep(50);
    expect(machine.github.fake.requests).toHaveLength(length);
    expect((await again.read()).available?.version).toBe('1.2.0');
  });

  it('says what stands in the way', async () => {
    const machine = await installMachine();
    const { send, server, read, stop } = await machine.boot();
    const look = async () => {
      await send('POST', '/system/update/check');
      await server.update.settled();
      return read();
    };
    expect((await look()).checks.error).toBe('unknown_repository');
    await stop();
    for (const [release, expected] of [
      [{ version: '3.0.0', info: { minimumVersion: '2.0.0' } }, { next: '2.0.0', obstacle: null }],
      [{ version: '3.0.0', info: { layout: 2 } }, { next: null, obstacle: 'installer_needed' }],
      [{ version: '3.0.0', summary: { format: 2 } }, { next: null, obstacle: 'installer_needed' }],
      [{ version: '3.0.0', summary: { archives: {} } }, { next: null, obstacle: 'unsupported_architecture' }],
      [{ version: '3.0.0', summary: { version: '9.9.9' } }, { next: null, obstacle: 'incomplete_release' }],
      [{ version: '0.9.0' }, null],
      [{ version: '1.0.0' }, null],
    ] as const) {
      machine.github.publish(release);
      const running = await machine.boot({ timers: { firstMs: 0, tickMs: 5, dailyMs: 0, retryMs: 0 } });
      // A slow machine takes more than the second `waitFor` gives by default, and still shows the answer of the release before.
      await vi.waitFor(
        async () => {
          const { checks, available } = await running.read();
          expect(checks.checkedAt).not.toBeNull();
          if (expected) expect(available).toMatchObject(expected);
          else expect(available).toBeNull();
        },
        { timeout: 10_000 },
      );
      await running.stop();
    }
  }, 60_000);

  it('is all that a server installed by hand can do', async () => {
    const github = await startGitHub();
    github.publish({ version: '9.0.0' });
    const server = await startTestServer({ store: { path: makeFolder(), github: toLocalGitHub(github.fake.origin), index: 'a/b/HEAD/index.json' }, update: { repository: { owner, name }, dataPath: 'none', restart: () => {} } });
    const send = browser(server, (await onboard(server)).cookie);
    await send('POST', '/system/update/check');
    await server.update.settled();
    expect((await send('GET', '/system/update')).body).toMatchObject({ installation: 'hand', available: { version: '9.0.0' } });
    expect(await send('POST', '/system/update/previews', {})).toMatchObject(error(409, 'not_managed'));
    expect(await send('GET', '/system/update/return')).toMatchObject(error(409, 'not_managed'));
  });
});

describe('preparing a version', () => {
  it('downloads it, checks it and shows it, leaving the one in use alone', async () => {
    const machine = await installMachine();
    const sha256 = machine.github.publish({ version: '1.1.0', info: { data: { database: 99, history: 1 } }, release: { body: 'Notes' } });
    const { send, server, preview } = await machine.boot();
    const steps = new Set<unknown>();
    server.state.subscribe('system/update', () => steps.add(server.state.read('system/update')?.step), () => {});
    const shown = await preview();
    expect(shown).toMatchObject({ version: '1.1.0', installedVersion: '1.0.0', sha256, notes: 'Notes', nodeVersion: '26.15.1', convertsData: true, checkedAgainst: ['release', 'github'], blockers: [] });
    expect(readFileSync(join(machine.versions, 'current'), 'utf8')).toBe('1.0.0\n');
    expect(existsSync(join(machine.versions, '1.1.0'))).toBe(false);
    await vi.waitFor(() => expect(steps).toContain('checking'));
    expect(await send('DELETE', `/system/update/previews/${shown.id}`)).toMatchObject({ status: 204 });
    expect(readdirSync(join(machine.versions, '.incoming'))).toEqual([]);
    expect(await send('POST', `/system/update/previews/${shown.id}/confirm`, { sha256 })).toMatchObject(error(404, 'unknown_preview'));
  });

  const release = { version: '1.1.0' };
  const bad = (entry: TarEntry) => ({ ...release, entries: [{ content: entry.type && entry.type !== '0' ? undefined : Buffer.from('x'), ...entry } as TarEntry] });
  it.each([
    ['a digest that is not the one of GitHub', 422, 'digest_mismatch', { ...release, release: { digest: `sha256:${'0'.repeat(64)}` } }],
    ['another sum in SHA256SUMS', 422, 'digest_mismatch', { ...release, sums: `${'0'.repeat(64)}  nexum-plus-1.1.0-linux-arm64.tar.gz\n` }],
    ['no SHA256SUMS', 422, 'incomplete_release', { ...release, sums: null }],
    ['an archive missing from SHA256SUMS', 422, 'incomplete_release', { ...release, sums: 'nothing\n' }],
    ['a symbolic link', 422, 'bad_archive', bad({ path: 'bin/link', type: '2', linkName: '/etc/passwd' })],
    ['a hard link', 422, 'bad_archive', bad({ path: 'bin/link', type: '1', linkName: 'release.json' })],
    ['a way out', 422, 'bad_archive', bad({ path: 'packages/../../../escaped' })],
    ['an absolute path', 422, 'bad_archive', bad({ path: '/tmp/escaped' })],
    ['a file nobody expects', 422, 'bad_archive', bad({ path: 'current' })],
    ['a hidden file', 422, 'bad_archive', bad({ path: 'node_modules/.bin/x' })],
    ['something that is no archive', 422, 'bad_archive', { ...release, archive: Buffer.from('not an archive') }],
    ['nothing but one file', 422, 'bad_release', { ...release, archive: gzipSync(createTar([{ path: 'README.md', content: Buffer.from('x') }])) }],
    ['another architecture inside', 422, 'wrong_architecture', { ...release, info: { arch: 'x64' as const } }],
    ['nothing for this architecture', 409, 'unsupported_architecture', { ...release, summary: { archives: {} } }],
    ['a size that is not announced', 422, 'too_large', { ...release, summary: { archives: { arm64: { fileName: 'nexum-plus-1.1.0-linux-arm64.tar.gz', size: 5, unpackedSize: 5, sha256: '0'.repeat(64) } } } }],
    ['another Node than it says', 422, 'bad_release', { ...release, info: { node: '27.0.0' } }],
    ['an older version', 409, 'not_later', { version: '0.9.0' }],
    ['the same version', 409, 'not_later', { version: '1.0.0' }],
    ['a version this one is too old for', 409, 'too_old', { ...release, info: { minimumVersion: '1.0.5' } }],
    ['a later kind of installation', 409, 'installer_needed', { ...release, info: { layout: 2 } }],
  ])('refuses %s', async (_name, status, code, published) => {
    const machine = await installMachine();
    machine.github.publish(published);
    const { send, read } = await machine.boot();
    const answer = await send('POST', '/system/update/previews', {});
    expect(answer, JSON.stringify(answer.body)).toMatchObject(error(status, code));
    if (code === 'too_old') expect(answer.body.error.version).toBe('1.0.5');
    expect(await read()).toMatchObject({ step: null });
    expect(readdirSync(machine.versions).filter((entry) => entry !== '.incoming').sort()).toEqual(['1.0.0', 'current']);
    if (existsSync(join(machine.versions, '.incoming'))) expect(readdirSync(join(machine.versions, '.incoming'))).toEqual([]);
    expect(existsSync(join(machine.versions, '../../escaped'))).toBe(false);
  });

  it('refuses a version that does not run here, and a disk without room', async () => {
    const machine = await installMachine();
    machine.github.publish(release);
    const { send, stop } = await machine.boot({ probe: () => Promise.reject(new Error('GLIBC_2.99 not found')) });
    expect(await send('POST', '/system/update/previews', {})).toMatchObject(error(422, 'not_runnable'));
    await stop();
    const full = await machine.boot({ readFreeBytes: async () => 5_000_000 });
    expect(await full.send('POST', '/system/update/previews', {})).toMatchObject(error(507, 'disk_full'));
  });

  it('takes the version that has to come first when asked', async () => {
    const machine = await installMachine();
    machine.github.publish({ version: '1.1.0' });
    machine.github.publish({ version: '2.0.0', info: { minimumVersion: '1.1.0' } });
    const { send, preview } = await machine.boot();
    expect((await preview({ version: '1.1.0' })).version).toBe('1.1.0');
    expect(await send('POST', '/system/update/previews', { version: '7.7.7' })).toMatchObject(error(409, 'no_release'));
    expect(await send('POST', '/system/update/previews', { version: '../x' })).toMatchObject(error(400, 'invalid_version'));
  });
});

describe('who may', () => {
  it('needs the permission, in a session', async () => {
    const machine = await installMachine();
    machine.github.publish({ version: '1.1.0' });
    const { server, send, preview } = await machine.boot();
    const shown = await preview();
    const calls = [
      ['POST', '/system/update/check'],
      ['PATCH', '/system/update/settings', { automaticCheck: false }],
      ['POST', '/system/update/previews', {}],
      ['POST', `/system/update/previews/${shown.id}/confirm`, { sha256: shown.sha256 }],
      ['DELETE', `/system/update/previews/${shown.id}`],
      ['GET', '/system/update/return'],
      ['POST', '/system/update/return', { version: '1.0.0' }],
      ['POST', '/system/update/outcome/read'],
    ] as const;
    for (const role of ['viewer', 'controller']) {
      const other = browser(server, (await signInAs(server, role)).cookie);
      for (const call of calls) expect(await other(...(call as unknown as Parameters<typeof other>)), `${call[0]} ${call[1]}`).toMatchObject(error(403, 'forbidden'));
    }
    const { token: secret } = (await send('POST', '/auth/tokens', { kind: 'api', name: 'script', permissions: ['system.view', 'system.manage'] })).body;
    const token = withToken(server, secret);
    expect((await token('GET', '/system/update')).status).toBe(200);
    for (const call of calls) expect(await token(...(call as unknown as Parameters<typeof token>)), `${call[0]} ${call[1]}`).toMatchObject(error(403, 'token_not_allowed'));
    // Someone else's preview is not theirs to install.
    const second = browser(server, (await signInAs(server, 'admin', 'second')).cookie);
    expect(await second('POST', `/system/update/previews/${shown.id}/confirm`, { sha256: shown.sha256 })).toMatchObject(error(404, 'unknown_preview'));
    expect(await send('POST', `/system/update/previews/${shown.id}/confirm`, { sha256: '0'.repeat(64) })).toMatchObject(error(409, 'preview_mismatch'));
  });

  it('is not given by someone who does not hold it', async () => {
    const server = await startTestServer();
    const send = browser(server, (await onboard(server)).cookie);
    const role = (await send('POST', '/roles', { name: 'Manager', permissions: ['users.manage', 'system.view'] })).body;
    const manager = browser(server, (await signInAs(server, role.id, 'manager')).cookie);
    const answer = await manager('POST', '/roles', { name: 'More', permissions: ['system.update'] });
    expect(answer.status).toBe(403);
  });
});

describe('while a device is being driven', () => {
  const startDriven = async () => {
    const machine = await installMachine();
    machine.github.publish({ version: '1.1.0' });
    const box = new FakeBox();
    const running = await machine.boot({}, {}, [box]);
    await running.send('PATCH', '/integrations/fake', { enabled: true });
    await running.send('POST', '/flows', { integration: 'fake' });
    box.handle.setAvailable({ capabilities: { level: 0, light: false } });
    const drive = (value: number) => running.send('POST', '/devices/fake_box/commands', { capability: 'level', value });
    return { machine, box, drive, ...running };
  };

  it('is refused, with what drives, and allowed after a general stop, which then stays', async () => {
    const { machine, box, drive, preview, confirm, send, isRestarted, stop, restart } = await startDriven();
    const shown = await preview();
    expect((await drive(40)).status).toBe(200);
    const refused = await confirm(shown);
    expect(refused).toMatchObject(error(409, 'device_in_use'));
    expect(refused.body.error.blockers).toEqual([{ kind: 'device', id: 'fake_box', name: 'Fake box', reasons: ['active', 'recent_command'] }]);
    // Back at its safe value, someone is still there.
    await drive(0);
    expect((await confirm(shown)).body.error.blockers).toMatchObject([{ reasons: ['recent_command'] }]);
    await drive(40);
    expect(restart).not.toHaveBeenCalled();
    await send('POST', '/safety/stop');
    expect(await confirm(shown)).toMatchObject({ status: 202, body: { step: 'restarting', target: '1.1.0' } });
    expect(await send('POST', '/safety/release')).toBeDefined();
    expect(await drive(40)).toMatchObject({ status: expect.not.toSatisfy((status: number) => status < 400) });
    expect(box.sent.at(-1)).not.toMatchObject({ value: 40 });
    await isRestarted();
    await stop();
    expect(existsSync(machine.mark)).toBe(true);
  });

  it('is refused after a general stop too when a lock was to stay closed: a restart would open it', async () => {
    const machine = await installMachine();
    machine.github.publish({ version: '1.1.0' });
    const lock = { key: 'lock', name: 'Lock', kind: 'toggle', role: 'lock', sensitivity: 'critical', safeValue: false, limits: { maxActiveMs: null }, linkLoss: 'keeps', isStopOptional: true } as const;
    const box = new FakeBox({ capabilities: [lock] });
    const { send, preview, confirm } = await machine.boot({}, {}, [box]);
    await send('PATCH', '/integrations/fake', { enabled: true });
    await send('POST', '/flows', { integration: 'fake' });
    box.handle.setAvailable({ capabilities: { lock: true } });
    const kept = await send('PUT', '/devices/fake_box/general-stop/lock', { keep: true });
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    await send('POST', '/safety/stop');
    const shown = await preview();
    expect(shown.blockers).toEqual([{ kind: 'device', id: 'fake_box', name: 'Fake box', reasons: ['kept_lock'] }]);
    expect(await confirm(shown)).toMatchObject(error(409, 'device_in_use'));
    box.handle.report({ capabilities: { lock: false } });
    expect((await confirm(shown)).status).toBe(202);
  });

  it('counts a playing pattern and a running automation', async () => {
    const { box, preview, send, server } = await startDriven();
    const { blockers } = await preview();
    expect(blockers).toEqual([]);
    box.play = async () => 'confirmed';
    vi.spyOn(server.automations, 'listRunning').mockReturnValue([{ id: 'dance', name: 'Dance' }]);
    const again = (await send('POST', '/system/update/previews', {})).body as UpdatePreview;
    expect(again.blockers).toEqual([{ kind: 'automation', id: 'dance', name: 'Dance', reasons: [] }]);
  });
});

describe.skipIf(!HAS_BASH)('changing version', () => {
  it('saves the data, starts the new version, and says that it went through', async () => {
    const machine = await installMachine();
    await updateTo(machine, '1.1.0');
    expect(readFileSync(join(machine.versions, 'current'), 'utf8')).toBe('1.0.0\n');
    const [backup] = readdirSync(join(machine.data, 'updates/backups'));
    expect(backup).toBe('1-1.0.0');
    const copy = new DatabaseSync(join(machine.data, 'updates/backups', backup!, 'nexum.db'), { readOnly: true });
    expect(copy.prepare('SELECT count(*) AS count FROM users').get()).toEqual({ count: 1 });
    copy.close();
    expect((await machine.startScript()).output).toContain('update from 1.0.0 to 1.1.0: start 1 of 2');

    const running = await machine.boot();
    expect(await running.read()).toMatchObject({ version: '1.1.0', settling: true, previous: null });
    expect(await running.send('GET', '/history/settings')).toMatchObject({ status: 200 });
    expect(await running.send('POST', '/system/update/previews', {})).toMatchObject(error(409, 'update_in_progress'));
    await running.settle();
    expect(await running.read()).toMatchObject({
      settling: false,
      previous: { version: '1.0.0' },
      outcome: { result: 'done', kind: 'update', from: '1.0.0', to: '1.1.0', read: false },
    });
    expect(existsSync(machine.mark)).toBe(false);
    expect(await running.send('POST', '/system/update/outcome/read')).toMatchObject({ status: 200, body: { outcome: { read: true } } });
  });

  it('brings the present version back with its data, and tells why', async () => {
    const machine = await installMachine();
    await updateTo(machine, '1.1.0', 'echo damaged >"$NEXUM_DATA_PATH/nexum.db"; exit 1\n');
    await machine.startScript();
    noteFailedStart(machine.data, new Error('Cannot read \u202ethis'));
    await machine.startScript();
    expect((await machine.startScript()).output).toContain('going back to 1.0.0');
    const { read, send } = await machine.boot();
    expect(await read()).toMatchObject({
      version: '1.0.0',
      previous: null,
      outcome: { result: 'undone', to: '1.1.0', reason: 'did_not_start', data: 'restored', message: 'Cannot read this', read: false },
    });
    expect((await send('GET', '/auth/me')).status).toBe(200);
    expect(existsSync(join(machine.versions, '1.1.0'))).toBe(false);
  });

  it('keeps a general stop pressed while the new version was not sure to stay', async () => {
    const machine = await installMachine();
    await updateTo(machine, '1.1.0', 'exit 1\n');
    await machine.startScript();
    const hesitating = await machine.boot();
    await hesitating.send('POST', '/safety/stop');
    await hesitating.stop();
    await machine.startScript();
    await machine.startScript();
    const { send, version } = await machine.boot();
    expect(version).toBe('1.0.0');
    expect((await send('GET', '/safety')).body).toMatchObject({ active: true });
  });

  it('changes nothing when the data cannot be saved', async () => {
    const machine = await installMachine();
    machine.github.publish({ version: '1.1.0' });
    const running = await machine.boot();
    vi.spyOn(running.storage, 'backUpTo').mockRejectedValue(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }));
    expect((await running.confirm(await running.preview())).status).toBe(202);
    await running.isRestarted();
    await running.stop();
    expect(existsSync(machine.mark)).toBe(false);
    await machine.startScript();
    const { read } = await machine.boot();
    expect(await read()).toMatchObject({ version: '1.0.0', outcome: { result: 'failed', reason: 'backup_failed', message: 'no space left on device' } });
  });

  it('returns to the version before with what it left, having told what is lost', async () => {
    const machine = await installMachine();
    await updateTo(machine, '1.1.0');
    await machine.startScript();
    const running = await machine.boot();
    await running.settle();
    const { send, server } = running;
    const guest = await signInAs(server, 'viewer', 'guest');
    await send('PATCH', '/system/settings', { installationName: 'Renamed' });
    const lost = (await send('GET', '/system/update/return')).body as ReturnPreview;
    expect(lost).toMatchObject({ version: '1.0.0', history: 'kept', blockers: [] });
    expect(lost.lost).toEqual([{ kind: 'accounts', counts: { added: 1, changed: 0, removed: 0 }, names: { added: ['guest'], changed: [], removed: [] } }]);
    const known = browser(server, guest.cookie);
    expect((await known('GET', '/auth/me')).status).toBe(200);

    expect(await send('POST', '/system/update/return', { version: '0.5.0' })).toMatchObject(error(409, 'no_previous_version'));
    await send('POST', '/safety/stop');
    expect(await send('POST', '/system/update/return', { version: '1.0.0' })).toMatchObject({ status: 202, body: { target: '1.0.0' } });
    await running.isRestarted();
    await running.stop();
    expect((await machine.startScript()).output).toContain('return from 1.1.0 to 1.0.0');
    const back = await machine.boot();
    await back.settle();
    expect(await back.read()).toMatchObject({ version: '1.0.0', previous: null, outcome: { result: 'done', kind: 'return', data: 'restored' } });
    expect((await back.send('GET', '/users')).body).toHaveLength(1);
    expect((await back.send('GET', '/safety')).body).toMatchObject({ active: true });
    expect(await back.send('GET', '/system/update/return')).toMatchObject(error(409, 'no_previous_version'));
    await back.server.update.settled();
    expect(existsSync(join(machine.versions, '1.1.0'))).toBe(false);
  });

  it('does not bring back a session that was ended since', async () => {
    const machine = await installMachine();
    const first = await machine.boot();
    const { cookie } = await signInAs(first.server, 'controller');
    await first.stop();
    await updateTo(machine, '1.1.0');
    await machine.startScript();
    const running = await machine.boot();
    await running.settle();
    expect((await browser(running.server, cookie)('POST', '/auth/logout')).status).toBeLessThan(300);
    await running.send('POST', '/system/update/return', { version: '1.0.0' });
    await running.isRestarted();
    await running.stop();
    await machine.startScript();
    const back = await machine.boot();
    expect((await browser(back.server, cookie)('GET', '/auth/me')).status).toBe(401);
    expect((await back.send('GET', '/auth/me')).status).toBe(200);
  });

  it('keeps three backups and two versions at most', async () => {
    const machine = await installMachine();
    for (const version of ['1.1.0', '1.2.0', '1.3.0', '1.4.0']) {
      await updateTo(machine, version);
      await machine.startScript();
    }
    const running = await machine.boot();
    await running.settle();
    await running.server.update.settled();
    expect(readdirSync(join(machine.data, 'updates/backups')).sort()).toEqual(['2-1.1.0', '3-1.2.0', '4-1.3.0']);
    expect(readdirSync(machine.versions).sort()).toEqual(['1.3.0', '1.4.0', 'current', 'previous']);
  });

  it('finds everything in order after a power failure at any moment before the mark', async () => {
    const machine = await installMachine();
    machine.github.publish({ version: '1.1.0' });
    // Cut while unpacking, once placed, and while saving.
    write(join(machine.versions, '.incoming/half/content/bin/node'), 'x');
    writeVersion(machine.versions, '1.1.0');
    write(join(machine.data, 'updates/backups/.partial/nexum.db'), 'half');
    write(join(machine.data, 'updates/pending.new'), 'kind=upd');
    expect((await machine.startScript()).code).toBe(0);
    const running = await machine.boot();
    await running.server.update.settled();
    expect(running.version).toBe('1.0.0');
    expect(readdirSync(machine.versions).sort()).toEqual(['1.0.0', 'current']);
    expect(readdirSync(join(machine.data, 'updates/backups'))).toEqual([]);
    expect((await running.confirm(await running.preview())).status).toBe(202);
  });
});

describe('what an open page needs', () => {
  it('hears of the version of the server first', async () => {
    const { server, cookie } = await startWithBoxes([]);
    await server.app.listen({ port: 0, host: '127.0.0.1' });
    const client = await connect(server, { cookie });
    await vi.waitFor(() => expect(client.servers).toEqual([{ type: 'server', version: expect.stringMatching(/^\d+\.\d+\.\d+/) }]));
    client.send({ type: 'subscribe', topic: 'system/update' });
    expect(await client.next()).toMatchObject({ type: 'result', ok: true });
    expect(await client.next()).toMatchObject({ type: 'snapshot', state: { installation: 'hand', step: null } });
  });
});

describe('data of a later version', () => {
  it('is refused, not damaged', () => {
    const path = join(makeFolder(), 'nexum.db');
    openSqliteStorage(path).close();
    const db = new DatabaseSync(path);
    db.exec('PRAGMA user_version = 999');
    db.close();
    expect(() => openSqliteStorage(path)).toThrow(/newer release/);
  });
});
