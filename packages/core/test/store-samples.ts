import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createTar, packIntegration, toArchiveName, type TarEntry } from '@nexumplus/sdk/pack';

const SAMPLES = fileURLToPath(new URL('./fixtures/sample_wave', import.meta.url));

export const SAMPLE = 'nexum-samples/wave';
/** Each of these repositories has one release that must be refused, for the reason in its name. */
const ATTACKS = 'nexum-attacks';

/** Builds a version of the sample as its author would: the code goes to `dist/`, then the helper of the SDK packs it. */
export async function packSample(version: '1.0.0' | '2.0.0', changes: { manifest?: object; code?: string } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'nexum-sample-'));
  try {
    const source = join(SAMPLES, version);
    mkdirSync(join(folder, 'dist'));
    cpSync(join(source, 'index.js'), join(folder, 'dist', 'index.js'));
    cpSync(join(source, 'manifest.json'), join(folder, 'manifest.json'));
    cpSync(join(SAMPLES, 'translations'), join(folder, 'translations'), { recursive: true });
    if (version === '2.0.0') cpSync(join(source, 'cards'), join(folder, 'cards'), { recursive: true });
    if (changes.manifest) writeFileSync(join(folder, 'manifest.json'), JSON.stringify(changes.manifest));
    if (changes.code !== undefined) writeFileSync(join(folder, 'dist', 'index.js'), changes.code);
    return await packIntegration(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export const MANIFEST = { id: 'bad', name: 'Bad', version: '1.0.0', apiVersion: 1, official: false };
const CODE = `export default { createFlow: () => ({}), parseEntry: (data) => data, setup: () => {} };\n`;

export function toEntries(manifest: object = MANIFEST, ...more: TarEntry[]): TarEntry[] {
  return [
    { path: 'manifest.json', content: Buffer.from(JSON.stringify(manifest)) },
    { path: 'dist/index.js', content: Buffer.from(CODE) },
    ...more,
  ];
}

const text = Buffer.from('x');
const damage = (tar: Buffer, change: (copy: Buffer) => void): Buffer => {
  const copy = Buffer.from(tar);
  change(copy);
  return copy;
};
const zeros = (count: number): Buffer => gzipSync(Buffer.alloc(count));

/** What each archive is refused with. All are named and tagged as they should be, so that only their content is wrong. */
export const BAD_ARCHIVES: Record<string, { code: string; archive: () => Buffer }> = {
  'parent-folder': entry('bad_archive', { path: 'dist/../../escaped.js' }),
  'absolute-path': entry('bad_archive', { path: '/tmp/escaped.js' }),
  'backslash': entry('bad_archive', { path: 'dist\\..\\..\\escaped.js' }),
  'drive-letter': entry('bad_archive', { path: 'C:/escaped.js' }),
  'dot-folder': entry('bad_archive', { path: './dist/other.js' }),
  'hidden-file': entry('bad_archive', { path: 'dist/.npmrc' }),
  'symbolic-link': entry('bad_archive', { path: 'dist/link', type: '2', linkName: '/etc/passwd' }),
  'hard-link': entry('bad_archive', { path: 'dist/link', type: '1', linkName: 'manifest.json' }),
  'character-device': entry('bad_archive', { path: 'dist/device', type: '3' }),
  'block-device': entry('bad_archive', { path: 'dist/device', type: '4' }),
  'pipe': entry('bad_archive', { path: 'dist/pipe', type: '6' }),
  'extended-header': entry('bad_archive', { path: 'dist/pax', type: 'x', content: Buffer.from('30 path=../../../escaped.js\n') }),
  'long-name': entry('bad_archive', { path: 'dist/long', type: 'L', content: text }),
  'duplicate': entry('bad_archive', { path: 'dist/index.js' }),
  'other-case': entry('bad_archive', { path: 'dist/INDEX.js' }),
  'folder-of-other-case': entry('bad_archive', { path: 'DIST/other.js' }),
  'file-as-folder': entry('bad_archive', { path: 'dist/index.js/inside.js' }),
  'windows-name': entry('bad_archive', { path: 'dist/con.js' }),
  'trailing-dot': entry('bad_archive', { path: 'dist/index.js.' }),
  'long-path': entry('bad_archive', { path: `dist/${'a'.repeat(130)}/${'b'.repeat(90)}` }),
  'native-code': entry('bad_archive', { path: 'dist/addon.node' }),
  'package-file': entry('bad_archive', { path: 'package.json' }),
  'node-modules': entry('bad_archive', { path: 'node_modules/left-pad/index.js' }),
  'too-many-files': {
    code: 'too_large',
    archive: () => gzipSync(createTar(toEntries(MANIFEST, ...Array.from({ length: 600 }, (_, index) => ({ path: `dist/f${index}` }))))),
  },
  'large-file': {
    code: 'too_large',
    archive: () => gzipSync(createTar(toEntries(MANIFEST, { path: 'dist/large', content: Buffer.alloc(20 * 1024 * 1024 + 1) }))),
  },
  // 1 GB of zeros in 1 MB, after an archive that is right.
  'bomb': { code: 'too_large', archive: () => Buffer.concat([gzipSync(createTar(toEntries())), ...Array<Buffer>(10).fill(zeros(100 * 1024 * 1024))]) },
  'after-the-end': { code: 'bad_archive', archive: () => gzipSync(Buffer.concat([createTar(toEntries()), Buffer.from('more')])) },
  'cut-short': { code: 'bad_archive', archive: () => gzipSync(createTar(toEntries()).subarray(0, 1200)) },
  'cut-gzip': { code: 'bad_archive', archive: () => gzipSync(createTar(toEntries())).subarray(0, 150) },
  'not-gzip': { code: 'bad_archive', archive: () => createTar(toEntries()) },
  'damaged-header': { code: 'bad_archive', archive: () => gzipSync(damage(createTar(toEntries()), (tar) => tar.write('9', 5, 'latin1'))) },
  'no-manifest': { code: 'files_missing', archive: () => gzipSync(createTar(toEntries().slice(1))) },
  'no-code': { code: 'files_missing', archive: () => gzipSync(createTar(toEntries().slice(0, 1))) },
  'manifest-is-no-json': { code: 'bad_manifest', archive: () => gzipSync(createTar([{ path: 'manifest.json', content: text }, ...toEntries().slice(1)])) },
  'card-outside': manifest('bad_manifest', { cards: [{ key: 'x', name: 'X', module: '../../../secret.js' }] }),
  'deceptive-name': manifest('bad_manifest', { name: 'Bad\u202egpj.exe' }),
  'other-sdk': manifest('incompatible_sdk', { apiVersion: 99 }),
  'other-id': manifest('id_mismatch', { id: 'another' }),
  'other-version': manifest('version_mismatch', { version: '1.0.1' }),
};

function entry(code: string, bad: TarEntry) {
  return { code, archive: () => gzipSync(createTar(toEntries(MANIFEST, { content: bad.type && bad.type !== '0' ? undefined : text, ...bad }))) };
}

function manifest(code: string, changes: object) {
  return { code, archive: () => gzipSync(createTar(toEntries({ ...MANIFEST, ...changes }))) };
}

/** A folder for the fake GitHub. */
export class GitHubFolder {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
    mkdirSync(join(path, 'repos'), { recursive: true });
  }

  /** Attaches files to a release, which becomes the latest. */
  publish(repository: string, tag: string, files: Record<string, Uint8Array>, release: object = {}): void {
    const folder = join(this.path, 'repos', repository, 'releases', tag);
    mkdirSync(folder, { recursive: true });
    for (const [name, content] of Object.entries(files)) writeFileSync(join(folder, name), content);
    writeFileSync(join(folder, 'release.json'), JSON.stringify(release));
    this.setLatest(repository, tag);
  }

  setLatest(repository: string, tag: string): void {
    this.write(`repos/${repository}/latest`, tag);
  }

  write(file: string, content: string | object): void {
    const path = join(this.path, file);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content, undefined, 2));
  }
}

/** Everything there is to try by hand. */
export async function writeSamples(path: string): Promise<GitHubFolder> {
  const github = new GitHubFolder(path);
  const first = await packSample('1.0.0');
  const second = await packSample('2.0.0');
  github.publish(SAMPLE, second.tag, { [second.fileName]: second.archive }, { body: '## 2.0.0\n\n- Strength is now called *Intensity*\n- A speed\n- A card' });
  github.publish(SAMPLE, first.tag, { [first.fileName]: first.archive }, { body: 'The first one.' });

  // The same sample, whose updates do not work.
  const failing = 'nexum-samples/failing';
  const as = (id: string, version: string) => ({ ...MANIFEST, id, name: 'Failing update', version });
  const works = await packSample('1.0.0', { manifest: as('failing_update', '1.0.0') });
  const throws = await packSample('1.0.0', { manifest: as('failing_update', '2.0.0'), code: `throw new Error('Broken on purpose');\n` });
  github.publish(failing, throws.tag, { [throws.fileName]: throws.archive });
  github.publish(failing, works.tag, { [works.fileName]: works.archive });

  for (const [name, { archive }] of Object.entries(BAD_ARCHIVES)) {
    github.publish(`${ATTACKS}/${name}`, 'v1.0.0', { [toArchiveName('bad', '1.0.0')]: archive() });
  }
  const good = gzipSync(createTar(toEntries()));
  const name = toArchiveName('bad', '1.0.0');
  github.publish(`${ATTACKS}/wrong-digest`, 'v1.0.0', { [name]: good }, { digest: `sha256:${'0'.repeat(64)}` });
  github.publish(`${ATTACKS}/redirected-away`, 'v1.0.0', { [name]: good }, { redirect: 'http://127.0.0.1:9/stolen' });
  github.publish(`${ATTACKS}/official-id`, 'v1.0.0', { [toArchiveName('virtual', '1.0.0')]: gzipSync(createTar(toEntries({ ...MANIFEST, id: 'virtual' }))) });
  github.publish(`${ATTACKS}/says-official`, 'v1.0.0', { [name]: gzipSync(createTar(toEntries({ ...MANIFEST, official: true }))) });
  github.publish(`${ATTACKS}/no-archive`, 'v1.0.0', { 'source.zip': text });
  github.publish(`${ATTACKS}/two-archives`, 'v1.0.0', { [name]: good, [toArchiveName('other', '1.0.0')]: good });
  github.publish(`${ATTACKS}/other-tag`, 'v3.0.0', { [name]: good });
  github.write(`repos/${ATTACKS}/no-release/readme`, 'Nothing was released');
  github.write(`repos/${ATTACKS}/moved/moved`, SAMPLE);

  github.write('index.json', {
    schemaVersion: 1,
    integrations: [
      {
        id: 'sample_wave',
        repository: SAMPLE,
        name: 'Sample wave',
        description: 'A simulated device, to try the store.',
        digests: { '1.0.0': `sha256:${first.sha256}` },
      },
      { id: 'other_id', repository: `${ATTACKS}/says-official`, name: 'Listed under another id' },
      { id: 'Bad Id', repository: SAMPLE, name: 'Left out: its id cannot be used' },
      { id: 'left_out', repository: 'https://example.com/x', name: 'Left out: not a repository' },
    ],
  });
  github.write('control.json', { offline: false, rateLimited: false });
  return github;
}
