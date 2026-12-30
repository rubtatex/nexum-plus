// Makes everything a release of the server holds, from what `npm run build` left:
//
//   node --conditions=development scripts/release.mjs [--arch arm64,x64] [--out release] [--cache folder] [--host]
//
// Nothing is compiled: every native library comes with its prebuilt files for each system, so that any machine makes the same
// archives. Node comes from nodejs.org and is checked against `packaging/release-inputs.json`. `--host` is to try an update on the machine it
// is run on, whichever it is: the archive then uses the Node that runs this script. Never publish that one.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { HISTORY_FORMAT } from '../packages/core/src/history/history-file.ts';
import { DATABASE_FORMAT } from '../packages/core/src/storage/migrations.ts';
import {
  ARCHITECTURES,
  LAYOUT,
  SERVER_ARCHIVE_LIMITS,
  SERVER_RULES,
  SUMS_NAME,
  toServerArchiveName,
  toSummaryName,
} from '../packages/core/src/update/release-files.ts';
import { createTar, isVersion } from '../packages/sdk/src/archive.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { values: options } = parseArgs({
  options: {
    arch: { type: 'string' },
    out: { type: 'string', default: 'release' },
    cache: { type: 'string' },
    host: { type: 'boolean', default: false },
  },
});

const readJson = (...path) => JSON.parse(readFileSync(join(ROOT, ...path), 'utf8'));
const { version } = readJson('package.json');
const inputs = readJson('packaging', 'release-inputs.json');
const lock = readJson('package-lock.json').packages;
const sha256Of = (content) => createHash('sha256').update(content).digest('hex');

/** Of the interface: what the build puts in its files. */
const BUNDLED = /^(vue|vue-router|vue-i18n|pinia|vuetify|@fortawesome\/.+|@fontsource(-variable)?\/.+)$/;
/** Noble and what it is built on ask for it to be installed, and never use it. */
const UNUSED = new Set(['patch-package']);
const LICENCE = /^(licen[sc]e|copying|notice|authors|ofl)/i;
const LEFT_OUT_FOLDERS = /^(test|tests|__tests__|docs?|examples?|benchmarks?|coverage)$/;
const LEFT_OUT_FILES = /\.(map|ts|mts|cts|flow|md|markdown|c|cc|cpp|h|hpp|m|mm|gyp|gypi|ya?ml|tgz|patch|test\.js)$/i;

for (const folder of ['packages/core', 'packages/app', ...listOfficial().map((id) => `integrations/${id}`)]) {
  if (!existsSync(join(ROOT, folder, 'dist'))) fail(`${folder} is not built: run "npm run build" first`);
}
for (const folder of ['packages/core', 'packages/app']) {
  if (readJson(folder, 'package.json').version !== version) fail(`${folder}/package.json is not at version ${version}`);
}
if (!isVersion(version)) fail(`${version} cannot be the version of a release`);
const notes = readNotes();

const architectures = options.host ? [process.arch] : (options.arch ?? ARCHITECTURES.join(',')).split(',');
if (!architectures.every((arch) => ARCHITECTURES.includes(arch))) fail(`--arch takes ${ARCHITECTURES.join(', ')}`);
const out = resolve(options.out);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const production = listPackages(['packages/core', ...listOfficial().map((id) => `integrations/${id}`)]);
const bundled = listPackages(['packages/app'], (name) => BUNDLED.test(name));
const about = {
  format: 1,
  version,
  minimumVersion: inputs.minimumVersion,
  layout: LAYOUT,
  node: options.host ? process.versions.node : inputs.node.version,
  data: { database: DATABASE_FORMAT, history: HISTORY_FORMAT },
};

const archives = {};
for (const arch of architectures) {
  const files = await collect(arch);
  const entries = [...files].sort(([one], [other]) => (one < other ? -1 : 1)).map(([path, content]) => ({ path, content, isExecutable: path === 'bin/node' }));
  for (const { path } of entries) {
    const problem = SERVER_RULES.explainBadPath(path) ?? SERVER_RULES.explainUnexpected(path, true);
    if (problem) fail(`${path}: ${problem}`);
  }
  const tar = createTar(entries);
  const archive = compress(tar);
  if (entries.length > SERVER_ARCHIVE_LIMITS.entries || tar.length > SERVER_ARCHIVE_LIMITS.unpackedBytes || archive.length > SERVER_ARCHIVE_LIMITS.archiveBytes) {
    fail('More than a server accepts');
  }
  const fileName = toServerArchiveName(version, arch);
  writeFileSync(join(out, fileName), archive);
  archives[arch] = { fileName, size: archive.length, unpackedSize: tar.length, sha256: sha256Of(archive) };
  console.log(`${fileName}: ${entries.length} files, ${toMegabytes(archive.length)} (${toMegabytes(tar.length)} unpacked)`);
}

writeFileSync(join(out, toSummaryName(version)), `${JSON.stringify({ ...about, archives }, undefined, 2)}\n`);
writeFileSync(join(out, 'install.sh'), readText('packaging', 'install.sh'));
packSdk();
const attached = readdirSync(out).sort();
writeFileSync(join(out, SUMS_NAME), attached.map((name) => `${sha256Of(readFileSync(join(out, name)))}  ${name}\n`).join(''));
// Beside, not attached: what the workflow gives as the text of the release.
writeFileSync(`${out}-notes.md`, `${notes}\n`);
console.log(`${out}: ${[...attached, SUMS_NAME].join(', ')}`);

// --- What goes in an archive

async function collect(arch) {
  const files = new Map();
  const platform = options.host ? process.platform : 'linux';
  files.set('release.json', Buffer.from(`${JSON.stringify({ ...about, arch }, undefined, 2)}\n`));
  for (const name of ['COPYING', 'COPYING.LESSER', 'THIRD-PARTY-NOTICES.md']) files.set(name, readFileText(name));
  files.set('THIRD-PARTY-LICENSES.txt', Buffer.from(describeLicences()));
  for (const name of ['run', 'nexum-plus.service']) files.set(`packaging/${name}`, readFileText(`packaging/${name}`));
  const node = options.host ? readHostNode() : await readNode(arch);
  files.set('bin/node', node.binary);
  files.set('NODE-LICENSE', node.licence);

  addFolder(files, 'packages/core/dist', 'packages/core/dist', (path) => !path.startsWith('testing'));
  files.set('packages/core/package.json', readFileSync(join(ROOT, 'packages/core/package.json')));
  addFolder(files, 'packages/app/dist', 'packages/app/dist', () => true, /\.map$/);
  for (const id of listOfficial()) {
    for (const name of ['manifest.json', 'package.json']) files.set(`integrations/${id}/${name}`, readFileSync(join(ROOT, 'integrations', id, name)));
    for (const folder of ['dist', 'translations', 'cards']) {
      if (existsSync(join(ROOT, 'integrations', id, folder))) addFolder(files, `integrations/${id}/${folder}`, `integrations/${id}/${folder}`);
    }
  }
  // Its own, not a link as in development.
  addFolder(files, 'packages/sdk/dist', 'node_modules/@nexumplus/sdk/dist');
  files.set('node_modules/@nexumplus/sdk/package.json', Buffer.from(toPublishedSdk()));

  for (const path of production) {
    addFolder(files, path, path, (file) => {
      const [top, target] = file.split('/');
      if (top === 'prebuilds') return target === `${platform}-${arch}` && !file.includes('musl');
      // What npm may have compiled for this machine.
      return !file.startsWith('build/Release/') && !LEFT_OUT_FOLDERS.test(top);
    });
    requireEntryPoints(files, path);
  }
  return files;
}

/** Without what only serves to work on it. `keep` gets each path inside the folder. A licence always stays. */
function addFolder(files, source, target, keep = () => true, leftOut = LEFT_OUT_FILES) {
  const root = join(ROOT, source);
  const visit = (folder) => {
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      if (entry.isDirectory()) visit(path);
      else if (!entry.isFile()) fail(`${source}/${path} is neither a file nor a folder`);
      else if (LICENCE.test(entry.name) || (keep(path) && !leftOut.test(entry.name))) files.set(`${target}/${path}`, readFileSync(join(root, path)));
    }
  };
  visit('');
}

/** What was left out must not be what the package is used by. */
function requireEntryPoints(files, folder) {
  const { main, exports } = readJson(folder, 'package.json');
  const listTargets = (value, condition) => {
    if (typeof value === 'string') return condition === 'types' || value.includes('*') ? [] : [value];
    return Object.entries(value ?? {}).flatMap(([key, inner]) => listTargets(inner, key.startsWith('types') ? 'types' : condition));
  };
  for (const target of [...listTargets(main), ...listTargets(exports)]) {
    const path = join(folder, target).replaceAll('\\', '/');
    if (/\.[cm]?js$/.test(path) && existsSync(join(ROOT, path)) && !files.has(path)) fail(`${path} was left out, and is how ${folder} is used`);
  }
}

/** The packages some workspaces need when they run, as paths in package-lock.json. */
function listPackages(workspaces, filter) {
  const found = new Set();
  const visit = (from, dependencies) => {
    for (const name of Object.keys(dependencies)) {
      if (UNUSED.has(name) || name.startsWith('@nexumplus/')) continue;
      const path = findPackage(from, name);
      if (found.has(path)) continue;
      if (!existsSync(join(ROOT, path))) {
        if (lock[path]?.optional) continue;
        fail(`${path} is not installed: run "npm ci" first`);
      }
      found.add(path);
      const { dependencies: needed = {}, optionalDependencies = {} } = lock[path];
      visit(path, { ...needed, ...optionalDependencies });
    }
  };
  for (const workspace of workspaces) {
    const { dependencies = {}, devDependencies = {} } = lock[workspace];
    visit(workspace, filter ? Object.fromEntries(Object.entries({ ...dependencies, ...devDependencies }).filter(([name]) => filter(name))) : dependencies);
  }
  return [...found].sort();
}

/** As Node looks for it: from the folder of who asks up to the root. */
function findPackage(from, name) {
  for (let folder = from; ; folder = folder.includes('/node_modules/') ? folder.slice(0, folder.lastIndexOf('/node_modules/')) : '') {
    const path = folder ? `${folder}/node_modules/${name}` : `node_modules/${name}`;
    if (lock[path]) return path;
    if (!folder) fail(`${name}, which ${from} needs, is not in package-lock.json`);
  }
}

function describeLicences() {
  const parts = [...new Set([...production, ...bundled])].map((path) => {
    const { name, version: installed, license } = readJson(path, 'package.json');
    const texts = readdirSync(join(ROOT, path)).filter((file) => LICENCE.test(file)).map((file) => readText(path, file).trim());
    const use = bundled.includes(path) && !production.includes(path) ? 'in the interface' : 'in the server';
    const terms = typeof license === 'string' ? license : 'see its text';
    return `${name} ${installed} (${terms}), ${use}\n\n${texts.join('\n\n') || 'Its package holds no other text.'}`;
  });
  return `Libraries that come with Nexum+. That of Node is in NODE-LICENSE.\n\n${parts.join(`\n\n${'-'.repeat(80)}\n\n`)}\n`;
}

// --- Node

async function readNode(arch) {
  const { version: wanted, sha256 } = inputs.node;
  const name = `node-v${wanted}-linux-${arch}`;
  const cache = resolve(options.cache ?? join(tmpdir(), 'nexum-release-cache'));
  const file = join(cache, `${name}.tar.gz`);
  if (!existsSync(file) || sha256Of(readFileSync(file)) !== sha256[arch]) {
    const response = await fetch(`https://nodejs.org/dist/v${wanted}/${name}.tar.gz`);
    if (!response.ok) fail(`nodejs.org answered ${response.status} for ${name}`);
    const content = Buffer.from(await response.arrayBuffer());
    if (sha256Of(content) !== sha256[arch]) fail(`${name}.tar.gz is not the file that was chosen: its SHA-256 is ${sha256Of(content)}`);
    mkdirSync(cache, { recursive: true });
    writeFileSync(`${file}.new`, content);
    renameSync(`${file}.new`, file);
  }
  const found = readTarFiles(gunzipSync(readFileSync(file)), [`${name}/bin/node`, `${name}/LICENSE`]);
  return { binary: found.get(`${name}/bin/node`), licence: found.get(`${name}/LICENSE`) };
}

/** Of an archive whose SHA-256 was checked. */
function readTarFiles(tar, names) {
  const found = new Map();
  for (let offset = 0; offset < tar.length && found.size < names.length; ) {
    const read = (start, length) => tar.toString('latin1', offset + start, offset + start + length).split('\0', 1)[0];
    const name = [read(345, 155), read(0, 100)].filter(Boolean).join('/');
    const size = Number.parseInt(read(124, 12), 8) || 0;
    if (names.includes(name)) found.set(name, tar.subarray(offset + 512, offset + 512 + size));
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  for (const name of names) if (!found.has(name)) fail(`${name} is not in the archive of Node`);
  return found;
}

/** Starts the Node of this machine: the start script is run by a shell everywhere. */
function readHostNode() {
  const path = process.execPath.replaceAll('\\', '/');
  return { binary: Buffer.from(`#!/bin/sh\nexec "${path}" "$@"\n`), licence: Buffer.from('This archive holds no Node.\n') };
}

// --- The SDK

/** What its package says once it leaves the repository, where its source is not. */
function toPublishedSdk() {
  const { exports, ...manifest } = readJson('packages/sdk/package.json');
  delete manifest.scripts;
  const published = Object.fromEntries(
    Object.entries(exports).map(([name, { types, default: code }]) => {
      const declarations = types.replace('./src/', './dist/').replace(/\.ts$/, '.d.ts');
      return [name, { types: declarations, ...(code && { default: code }) }];
    }),
  );
  return `${JSON.stringify({ ...manifest, exports: published, files: ['dist'] }, undefined, 2)}\n`;
}

function packSdk() {
  const folder = mkdtempSync(join(tmpdir(), 'nexum-sdk-'));
  try {
    cpSync(join(ROOT, 'packages/sdk/dist'), join(folder, 'dist'), { recursive: true });
    writeFileSync(join(folder, 'package.json'), toPublishedSdk());
    writeFileSync(join(folder, 'README.md'), readText('packages', 'sdk', 'README.md'));
    writeFileSync(join(folder, 'LICENSE'), readText('COPYING.LESSER'));
    writeFileSync(join(folder, 'COPYING'), readText('COPYING'));
    // npm, as an author would get it from the registry. On Windows it is a script that only a shell starts.
    execFileSync('npm', ['pack', '--silent'], { cwd: folder, shell: process.platform === 'win32', stdio: ['ignore', 'ignore', 'inherit'] });
    const made = readdirSync(folder).find((name) => name.endsWith('.tgz'));
    if (!made) fail('npm made no archive of the SDK');
    cpSync(join(folder, made), join(out, made));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// ---

function listOfficial() {
  return readdirSync(join(ROOT, 'integrations'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name).sort();
}

/** The part of CHANGELOG.md about this version. */
function readNotes() {
  const parts = readText('CHANGELOG.md').split(/^## /m).slice(1);
  const part = parts.find((text) => text.split('\n', 1)[0].trim().split(' ')[0] === version);
  const text = part?.slice(part.indexOf('\n')).trim();
  if (!text) fail(`CHANGELOG.md says nothing of version ${version}`);
  return text;
}

/** Git may have given these other line ends: they go to Linux. */
function readText(...path) {
  return readFileSync(join(ROOT, ...path), 'utf8').replaceAll('\r\n', '\n');
}

function readFileText(name) {
  return Buffer.from(readText(name));
}

function compress(tar) {
  const archive = gzipSync(tar, { level: 9 });
  // The system it was made on.
  archive[9] = 255;
  return archive;
}

function toMegabytes(bytes) {
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

function fail(message) {
  console.error(`${basename(import.meta.filename)}: ${message}`);
  process.exit(1);
}
