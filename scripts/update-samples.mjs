// Makes everything needed to try an update of the server on this machine, without installing anything nor reaching GitHub:
//
//   npm run build
//   node --conditions=development scripts/update-samples.mjs <folder>
//
// `<folder>/machine` is what the installer would have made, with this version; `<folder>/github` is for `scripts/fake-github.mjs`, with
// later versions that work or not; `<folder>/service.sh` stands for systemd. All of them are this version under other numbers.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { SERVER_RULES, toServerArchiveName, toSummaryName } from '../packages/core/src/update/release-files.ts';
import { unpack } from '../packages/core/src/store/unpack.ts';
import { createTar } from '../packages/sdk/src/archive.ts';

const REPOSITORY = 'rubtatex/nexum-plus';
const [target] = process.argv.slice(2);
if (!target) {
  console.error('Usage: node --conditions=development scripts/update-samples.mjs <folder>');
  process.exit(1);
}
const folder = resolve(target);
const root = fileURLToPath(new URL('..', import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
execFileSync(process.execPath, ['--conditions=development', join(root, 'scripts/release.mjs'), '--host', '--out', join(folder, 'release')], { stdio: 'inherit' });

const [versions, data, github] = [join(folder, 'machine/versions'), join(folder, 'machine/data'), join(folder, 'github')];
for (const path of [join(folder, 'machine'), github]) rmSync(path, { recursive: true, force: true });
const installed = join(versions, version);
mkdirSync(installed, { recursive: true });
mkdirSync(data, { recursive: true });
await unpack(join(folder, 'release', toServerArchiveName(version, process.arch)), installed, SERVER_RULES);
writeFileSync(join(versions, 'current'), `${version}\n`);

const files = readdirSync(installed, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name).slice(installed.length + 1).replaceAll('\\', '/'))
  .sort();
const MAIN = 'packages/core/dist/main.js';
const HANG = `setInterval(() => undefined, 1_000);\nconsole.log('This version starts, and never says that it works');\n`;

publish('0.2.0', 'Works.\n\n- Everything is the same under another number.');
publish('0.3.0', 'Does not start: the present version comes back at the third start.', { [MAIN]: `throw new Error('Broken on purpose');\n` });
publish('0.4.0', 'Starts, and never says that it works: the present version comes back after 20 seconds here, 90 on a real machine.', { [MAIN]: HANG });
publish('0.5.0', 'Needs 0.2.0 first.', {}, { minimumVersion: '0.2.0' });
publish('0.6.0', 'Its archive is not the one of its SHA-256.', {}, {}, true);
setLatest('0.2.0');

const toShell = (path) => path.replaceAll('\\', '/');
writeFileSync(
  join(folder, 'service.sh'),
  `#!/bin/sh
# What systemd does: starts it again whenever it ends. Ctrl+C ends both.
export NEXUM_VERSIONS_PATH='${toShell(versions)}' NEXUM_DATA_PATH='${toShell(data)}'
export NEXUM_HOST=127.0.0.1 NEXUM_PORT="\${NEXUM_PORT:-8750}" NEXUM_DEV_GITHUB="\${NEXUM_DEV_GITHUB:-http://127.0.0.1:8751}"
export NEXUM_CONFIRM_SECONDS=20 NEXUM_PAUSE_SECONDS=5
trap 'exit 0' INT TERM
while :; do
  sh '${toShell(join(root, 'packaging/run'))}'
  echo "--- ended with $?, again in 2 seconds"
  sleep 2
done
`,
);
console.log(`
In a first terminal:   node scripts/fake-github.mjs "${toShell(github)}" 8751
In a second one:       sh "${toShell(join(folder, 'service.sh'))}"
Then:                  http://127.0.0.1:8750

The latest release is 0.2.0. For another one, write v0.3.0, v0.4.0, v0.5.0 or v0.6.0 in
${toShell(join(github, 'repos', REPOSITORY, 'latest'))}`);

function publish(number, notes, changes = {}, about = {}, isDamaged = false) {
  const info = { ...JSON.parse(readFileSync(join(installed, 'release.json'), 'utf8')), ...about, version: number };
  const manifest = { ...JSON.parse(readFileSync(join(installed, 'packages/core/package.json'), 'utf8')), version: number };
  const changed = { 'release.json': JSON.stringify(info), 'packages/core/package.json': JSON.stringify(manifest), ...changes };
  const tar = createTar(files.map((path) => ({ path, content: changed[path] === undefined ? readFileSync(join(installed, path)) : Buffer.from(changed[path]), isExecutable: path === 'bin/node' })));
  const archive = gzipSync(tar, { level: 1 });
  const sha256 = isDamaged ? '0'.repeat(64) : createHash('sha256').update(archive).digest('hex');
  const fileName = toServerArchiveName(number, info.arch);
  const { arch, ...common } = info;
  const release = join(github, 'repos', REPOSITORY, 'releases', `v${number}`);
  mkdirSync(release, { recursive: true });
  writeFileSync(join(release, fileName), archive);
  writeFileSync(join(release, 'SHA256SUMS'), `${sha256}  ${fileName}\n`);
  writeFileSync(join(release, toSummaryName(number)), JSON.stringify({ ...common, archives: { [arch]: { fileName, size: archive.length, unpackedSize: tar.length, sha256 } } }));
  writeFileSync(join(release, 'release.json'), JSON.stringify({ body: notes, published_at: new Date().toISOString() }));
}

function setLatest(number) {
  writeFileSync(join(github, 'repos', REPOSITORY, 'latest'), `v${number}`);
}
