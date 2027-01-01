import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, onTestFinished } from 'vitest';
import { startFakeGitHub } from './fake-github.ts';
import { BASH, HAS_BASH, makeFolder, REPOSITORY_ROOT, runBash, toShellPath, write } from './shell.ts';
import { GitHubFolder } from './store-samples.ts';
import { publishServer, SERVER, type ServerRelease } from './update-samples.ts';

const INSTALLER = join(REPOSITORY_ROOT, 'packaging/install.sh');
/** As the shell writes it: `/c/Users` rather than `C:/Users`. */
const toRootedPath = (path: string) => toShellPath(path).replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`);
const readPackaged = (name: string) => Buffer.from(readFileSync(join(REPOSITORY_ROOT, 'packaging', name), 'utf8').replaceAll('\r\n', '\n'));

/** What stands for the server: it answers, confirms that it works as the real one does, and ends when asked. */
const SERVER_CODE = `
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
const { NEXUM_DATA_PATH: data, NEXUM_VERSIONS_PATH: versions, NEXUM_PORT: port } = process.env;
const NAME = undefined;
const db = new DatabaseSync(data + '/nexum.db');
db.exec('CREATE TABLE IF NOT EXISTS starts (at TEXT)');
db.exec("INSERT INTO starts VALUES ('now')");
db.close();
let questions = 0;
const server = createServer((request, response) => {
  const status = ++questions > 2 ? { state: 'held', host: 'nexum-2.local' } : { state: 'probing', host: null };
  response.end(request.url === '/api/v1/onboarding' ? JSON.stringify({ needed: true, networkName: NAME ?? status }) : 'ok');
  if (request.url === '/stop') setImmediate(() => process.exit(0));
});
server.listen(Number(port), '127.0.0.1', () => {
  const mark = data + '/updates/pending';
  if (existsSync(mark)) {
    writeFileSync(versions + '/previous', /^from=(.*)$/m.exec(readFileSync(mark, 'utf8'))[1]);
    rmSync(mark);
  }
});
`;

/** The same, which holds this name on the network from the start. */
const withName = (status: object) => SERVER_CODE.replace('NAME = undefined', `NAME = ${JSON.stringify(status)}`);

/** The commands of the system, as far as the installer uses them. Each says what it was asked in \`calls\`. */
const LOG = 'echo "$(basename "$0") $*" >>"$STATE/calls"\n';
const STAND_INS: Record<string, string> = {
  id: 'echo "${FAKE_UID:-0}"',
  uname: 'if [ "$1" = -s ]; then echo Linux; else echo "${FAKE_MACHINE:-aarch64}"; fi',
  dpkg: 'echo "${FAKE_USERLAND:-arm64}"',
  getconf: 'echo "glibc ${FAKE_GLIBC:-2.36}"',
  hostname: 'if [ "${1:-}" = -I ]; then echo "192.168.1.20 fd00::20 fe80::1"; else echo pi; fi',
  chown: LOG,
  ss: 'port=${6##*:}; if grep -qx "$port" "$STATE/ports" 2>/dev/null; then echo "LISTEN 0 511 0.0.0.0:$port 0.0.0.0:* users:((\\"nginx\\",pid=812,fd=6))"; fi',
  getent: 'case $1 in passwd) grep "^$2:" "$STATE/passwd" ;; group) case $2 in dialout|audio) ;; *) exit 2 ;; esac ;; esac',
  useradd: `${LOG}for name; do :; done; echo "$name:x:990:990::/:/usr/sbin/nologin" >>"$STATE/passwd"`,
  usermod: LOG,
  userdel: `${LOG}: >"$STATE/passwd"`,
  runuser: `${LOG}[ "$1 $2 $3" = "-u nexum --" ] || exit 9; shift 3; exec "$@"`,
  systemctl: `${LOG}prefix=$NEXUM_INSTALL_ROOT/opt/nexum-plus
settings=$NEXUM_INSTALL_ROOT/etc/nexum-plus/nexum-plus.env
stop() {
  rm -f "$STATE/running"
  curl -s -o /dev/null --noproxy '*' "http://127.0.0.1:$(cat "$STATE/port" 2>/dev/null || echo 1)/stop" || true
  while [ -e "$STATE/alive" ]; do sleep 0.1; done
}
start() {
  touch "$STATE/running" "$STATE/alive"
  (
    while [ -e "$STATE/running" ]; do
      set -a; . "$settings"; set +a
      echo "$NEXUM_PORT" >"$STATE/port"
      NEXUM_PAUSE_SECONDS=0 sh "$prefix/run"
      sleep 0.1
    done
    rm -f "$STATE/alive"
  ) >>"$STATE/journal" 2>&1 </dev/null &
}
case $1 in
  start) start ;;
  restart) stop; start ;;
  stop) stop ;;
  disable) stop ;;
  is-active) exit "\${FAKE_NO_MDNS:-0}" ;;
esac`,
};

async function getFreePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function makeMachine() {
  const github = new GitHubFolder(join(makeFolder(), 'github'));
  const fake = await startFakeGitHub(github.path);
  onTestFinished(() => fake.close());
  const root = makeFolder();
  const state = makeFolder();
  const commands = makeFolder();
  for (const [name, content] of Object.entries(STAND_INS)) write(join(commands, name), `#!/bin/bash\n${content}\n`, true);
  write(join(state, 'passwd'), '');
  mkdirSync(join(root, 'run/systemd/system'), { recursive: true });
  mkdirSync(join(root, 'etc/systemd/system'), { recursive: true });
  write(join(root, 'etc/os-release'), 'PRETTY_NAME="Debian GNU/Linux 13 (trixie)"\nID=debian\nVERSION_ID="13"\n');
  const port = await getFreePort();

  const publish = ({ entries = [], main = SERVER_CODE, ...release }: ServerRelease) =>
    publishServer(github, {
      ...release,
      main,
      node: `#!/bin/sh\nexec "${toShellPath(process.execPath)}" --conditions=development "$@"\n`,
      entries: [
        { path: 'packages/core/package.json', content: Buffer.from('{"type":"module"}') },
        { path: 'packages/core/dist/update/cli.js', content: Buffer.from(`import ${JSON.stringify(pathToFileURL(join(REPOSITORY_ROOT, 'packages/core/src/update/cli.ts')).href)};\n`) },
        { path: 'packaging/run', content: readPackaged('run'), isExecutable: true },
        { path: 'packaging/nexum-plus.service', content: readPackaged('nexum-plus.service') },
        ...entries,
      ],
    });

  /** `answers` are what is typed in the terminal; without them there is none. The script comes through a pipe, as from curl. */
  const run = async (args: string[] = [], { answers, env = {}, script }: { answers?: string[]; env?: Record<string, string>; script?: string } = {}) => {
    const typed = join(state, 'typed');
    if (answers) write(typed, answers.map((answer) => `${answer}\n`).join(''));
    const text = script ?? readFileSync(INSTALLER, 'utf8').replaceAll('\r\n', '\n');
    return runBash(
      // Both outputs as one, so that what is read is in the order it was written.
      ['-c', 'export PATH="$STAND_INS:$PATH"; bash -s -- "$@" 2>&1', 'install', ...args],
      {
        STAND_INS: toRootedPath(commands),
        STATE: toRootedPath(state),
        NEXUM_INSTALL_ROOT: toRootedPath(root),
        NEXUM_INSTALL_TERMINAL: answers ? toRootedPath(typed) : toRootedPath(join(state, 'none')),
        NEXUM_INSTALL_PATIENCE: '40',
        NEXUM_INSTALL_REPOSITORY: SERVER,
        NEXUM_DEV_GITHUB: fake.origin,
        ...env,
      },
      text,
    );
  };
  const read = (path: string) => (existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : undefined);
  const calls = () => (existsSync(join(state, 'calls')) ? readFileSync(join(state, 'calls'), 'utf8') : '');
  onTestFinished(async () => {
    if (existsSync(join(state, 'running'))) await runBash(['-c', '"$STAND_INS/systemctl" stop'], { STAND_INS: toRootedPath(commands), STATE: toRootedPath(state), NEXUM_INSTALL_ROOT: toRootedPath(root) });
  });
  return { root, state, publish, run, read, calls, port, isThere: () => existsSync(join(root, 'opt/nexum-plus')), take: (taken: number) => write(join(state, 'ports'), `${taken}\n`) };
}

const VERSIONS = 'opt/nexum-plus/versions';

describe.skipIf(!HAS_BASH)('the installer', { timeout: 90_000 }, () => {
  it('installs, having said what it does and asked for the port, and starts', async () => {
    const machine = await makeMachine();
    machine.publish({ version: '1.0.0' });
    machine.take(80);
    const { code, output } = await machine.run([], { answers: ['', 'many', String(machine.port), 'y'] });
    expect(output).toContain('Port of the web interface, from 1 to 65535 [80]:');
    expect(output).toContain('Port 80 is already used by "nginx" (process 812)');
    expect(output).toContain('"many" is not a port');
    expect(output).toContain('Continue? [Y/n]');
    // The name it holds, which it was still looking for when it was first asked.
    expect(output.split('\n').filter((line) => line.startsWith('  http://'))).toEqual(
      ['nexum-2.local', 'pi.local', '192.168.1.20', '[fd00::20]'].map((host) => `  http://${host}:${machine.port}`),
    );
    expect(code, output).toBe(0);
    expect(machine.read(`${VERSIONS}/current`)).toBe('1.0.0\n');
    expect(machine.read('etc/nexum-plus/nexum-plus.env')).toContain(`NEXUM_PORT=${machine.port}\n`);
    const unit = machine.read('etc/systemd/system/nexum-plus.service')!;
    expect(unit).not.toMatch(/@[A-Z]+@/);
    expect(unit).toContain('User=nexum\n');
    expect(readdirSync(join(machine.root, VERSIONS)).sort()).toEqual(['1.0.0', 'current']);
    const calls = machine.calls();
    expect(calls).toContain('usermod -a -G dialout nexum');
    expect(calls).toContain('systemctl enable nexum-plus');
    // What came from the archive never runs as root.
    expect(calls).toMatch(/runuser -u nexum -- .*bin\/node --version/);
  });

  it('asks nothing without a terminal, and refuses what it cannot decide', async () => {
    const machine = await makeMachine();
    machine.publish({ version: '1.0.0', main: withName({ state: 'taken', host: null }) });
    machine.take(80);
    expect(await machine.run()).toMatchObject({ code: 1, output: expect.stringContaining('Choose another one with --port') });
    expect(machine.isThere()).toBe(false);
    const { code, output } = await machine.run(['--port', String(machine.port)], { env: { FAKE_NO_MDNS: '1' } });
    expect(code, output).toBe(0);
    expect(output).not.toContain('Continue?');
    // Without a name on the network, only the addresses are left.
    expect(output).not.toContain('.local');
    expect(output).toContain(`http://192.168.1.20:${machine.port}`);
  });

  it.each([
    ['a user who is not root', { FAKE_UID: '1000' }, 'has to run as root'],
    ['Raspberry Pi OS 32-bit, even with a 64-bit kernel', { FAKE_USERLAND: 'armhf' }, 'Raspberry Pi OS (64-bit)'],
    ['another processor', { FAKE_USERLAND: 'riscv64' }, 'only for arm64 and x64'],
    ['an old system', { FAKE_GLIBC: '2.24' }, 'too old'],
    ['a machine the release has nothing for', { FAKE_USERLAND: 'amd64' }, 'nothing for this machine (x64)'],
  ])('refuses %s', async (_name, env, message) => {
    const machine = await makeMachine();
    machine.publish({ version: '1.0.0' });
    expect(await machine.run(['--yes', '--port', String(machine.port)], { env })).toMatchObject({ code: 1, output: expect.stringContaining(message) });
    expect(machine.isThere()).toBe(false);
  });

  it('asks before trying a system it does not know', async () => {
    const machine = await makeMachine();
    machine.publish({ version: '1.0.0' });
    write(join(machine.root, 'etc/os-release'), 'PRETTY_NAME="Ubuntu 26.04"\nID=ubuntu\nVERSION_ID="26.04"\n');
    expect(await machine.run([], { answers: [''] })).toMatchObject({ code: 1, output: expect.stringMatching(/never tried on Ubuntu 26\.04[^]*Try all the same\? \[y\/N\][^]*Nothing was changed/) });
    expect((await machine.run([])).code).toBe(1);
  });

  it('changes nothing when what it received is not what was published', async () => {
    const machine = await makeMachine();
    const args = ['--yes', '--port', String(machine.port)];
    machine.publish({ version: '1.0.0', sums: `${'0'.repeat(64)}  nexum-plus-1.0.0-linux-arm64.tar.gz\n` });
    expect(await machine.run(args)).toMatchObject({ code: 1, output: expect.stringContaining('its SHA-256 differs') });
    machine.publish({ version: '1.0.0', entries: [{ path: 'bin/link', type: '2', linkName: '/etc/passwd' }] });
    expect(await machine.run(args)).toMatchObject({ code: 1, output: expect.stringContaining('something it should not') });
    expect(await machine.run([...args, '--version', '7.0.0'])).toMatchObject({ code: 1, output: expect.stringContaining('Could not read the list') });
    expect(machine.isThere()).toBe(false);
    expect(machine.calls()).not.toContain('useradd');
  });

  it('does nothing when its own download was cut', async () => {
    const machine = await makeMachine();
    machine.publish({ version: '1.0.0' });
    const text = readFileSync(INSTALLER, 'utf8').replaceAll('\r\n', '\n');
    for (const part of [0.2, 0.5, 0.9, 0.999]) {
      await machine.run(['--yes', '--port', String(machine.port)], { script: text.slice(0, Math.floor(text.length * part)) });
      expect(machine.calls()).toBe('');
      expect(machine.isThere()).toBe(false);
    }
  });

  it('updates when it is run again, keeping the data and the settings', async () => {
    const machine = await makeMachine();
    machine.publish({ version: '1.0.0', main: withName({ state: 'held', host: 'not a name.local' }) });
    expect((await machine.run(['--yes', '--port', String(machine.port)])).output).not.toContain('not a name');
    const settings = join(machine.root, 'etc/nexum-plus/nexum-plus.env');
    write(settings, `${readFileSync(settings, 'utf8')}NEXUM_ALLOWED_HOSTS=home.example.org\n`);
    expect(await machine.run([], { answers: [''] })).toMatchObject({ code: 0, output: expect.stringContaining('already installed') });
    machine.publish({ version: '1.1.0' });
    // Its own port is not one that is taken.
    machine.take(machine.port);
    const { code, output } = await machine.run([], { answers: ['', ''] });
    expect(code, output).toBe(0);
    expect(output).toContain('Nexum+ 1.0.0 is installed. This will update it to 1.1.0');
    expect(machine.read(`${VERSIONS}/current`)).toBe('1.1.0\n');
    expect(machine.read(`${VERSIONS}/previous`)).toBe('1.0.0');
    expect(readFileSync(settings, 'utf8')).toMatch(/NEXUM_ALLOWED_HOSTS=home\.example\.org\n[^]*NEXUM_PORT=\d+\n/);
    expect(readdirSync(join(machine.root, 'var/lib/nexum-plus/updates/backups'))).toEqual(['1-1.0.0']);
    expect(await machine.run(['--yes', '--version', '1.0.0'])).toMatchObject({ code: 1, output: expect.stringContaining('later than 1.0.0') });
    machine.publish({ version: '3.0.0', info: { minimumVersion: '2.0.0' } });
    expect(await machine.run(['--yes'])).toMatchObject({ code: 1, output: expect.stringContaining('add --version 2.0.0') });
    expect(existsSync(join(machine.state, 'running'))).toBe(true);
  });

  it('says so when the new version does not work, and the one before is back', async () => {
    const machine = await makeMachine();
    machine.publish({ version: '1.0.0' });
    await machine.run(['--yes', '--port', String(machine.port)]);
    machine.publish({ version: '1.1.0', main: 'process.exit(1);\n' });
    const { code, output } = await machine.run(['--yes']);
    expect(output).toContain('Version 1.1.0 did not work: 1.0.0 is back, with its data.');
    expect(code).toBe(1);
    expect(machine.read(`${VERSIONS}/current`)).toBe('1.0.0\n');
  });

  it('removes itself and leaves the data, which only the word deletes', async () => {
    const machine = await makeMachine();
    machine.publish({ version: '1.0.0' });
    await machine.run(['--yes', '--port', String(machine.port)]);
    const data = join(machine.root, 'var/lib/nexum-plus');
    expect(await machine.run(['--uninstall', '--purge', '--yes'])).toMatchObject({ code: 1, output: expect.stringContaining('needs a terminal') });
    expect(await machine.run(['--uninstall', '--purge', '--yes'], { answers: ['yes'] })).toMatchObject({ code: 1, output: expect.stringContaining('Nothing was changed') });
    expect(machine.isThere()).toBe(true);
    expect(await machine.run(['--uninstall'], { answers: ['n'] })).toMatchObject({ code: 1 });
    expect(machine.isThere()).toBe(true);
    expect((await machine.run(['--uninstall'], { answers: [''] })).code).toBe(0);
    expect(machine.isThere()).toBe(false);
    expect(machine.read('etc/systemd/system/nexum-plus.service')).toBeUndefined();
    expect(existsSync(join(data, 'nexum.db'))).toBe(true);
    expect(machine.calls()).not.toContain('userdel');
    expect((await machine.run(['--uninstall', '--purge'], { answers: ['delete'] })).code).toBe(0);
    expect(existsSync(data)).toBe(false);
    expect(machine.read('etc/nexum-plus/nexum-plus.env')).toBeUndefined();
    expect(machine.calls()).toContain('userdel nexum');
  });

  it('refuses folders that would be dangerous to delete', async () => {
    const machine = await makeMachine();
    for (const path of ['/', '/opt', '/opt/../etc', '/opt/x y', 'opt/nexum-plus']) {
      expect(await machine.run(['--uninstall', '--yes'], { env: { NEXUM_INSTALL_PREFIX: path } }), path).toMatchObject({ code: 1, output: expect.stringContaining('cannot be used') });
    }
  });
});

it.skipIf(!HAS_BASH)('the shells find nothing wrong in the scripts', async () => {
  expect(BASH).toBeTruthy();
  for (const name of ['install.sh', 'run']) {
    const path = join(REPOSITORY_ROOT, 'packaging', name);
    expect(readFileSync(path, 'utf8'), `${name} must keep Unix line ends`).not.toContain('\r');
    expect(await runBash(['-n', toShellPath(path)])).toEqual({ code: 0, output: '' });
  }
});
