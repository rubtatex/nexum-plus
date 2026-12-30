import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readFields } from '../src/update/installation.ts';
import { HAS_BASH, makeFolder, REPOSITORY_ROOT, runBash, toShellPath, write, writeVersion } from './shell.ts';

const SCRIPT = toShellPath(join(REPOSITORY_ROOT, 'packaging/run'));

/** What a version does when it starts, as far as files go. */
const STARTED = 'echo "$NEXUM_VERSIONS_PATH" >"$NEXUM_DATA_PATH/seen"\n';
const CONVERT = 'echo converted >"$NEXUM_DATA_PATH/nexum.db"; echo more >"$NEXUM_DATA_PATH/nexum.db-wal"\n';
const CONFIRM = (previous: string) =>
  `echo ${previous} >"$NEXUM_VERSIONS_PATH/previous"; rm -f "$NEXUM_DATA_PATH/updates/pending"\n`;
const WORKS = STARTED + CONVERT + CONFIRM('1.0.0');
const BREAKS = `${STARTED}${CONVERT}exit 1\n`;

/** Ends the script the way a power failure does, before its `CUT`th command that changes something. */
const CUTTER = `
set -T
count=0
trap 'case $BASH_COMMAND in "mv "*|"rm "*|"cp "*|"mkdir "*|"printf "*">"*|exec*) count=$((count + 1)); [ "$count" -ne "$CUT" ] || kill -KILL $$;; esac' DEBUG
. "$0"
`;

function makeLayout(newMain: string, mark: Record<string, string> = {}) {
  const folder = makeFolder();
  const [versions, data] = [join(folder, 'versions'), join(folder, 'data')];
  writeVersion(versions, '1.0.0', STARTED);
  writeVersion(versions, '1.1.0', newMain);
  write(join(versions, 'current'), '1.0.0\n');
  write(join(data, 'nexum.db'), 'data');
  write(join(data, 'history.db'), 'curves');
  write(join(data, 'history.db-wal'), 'last curves');
  const backup = join(data, 'updates/backups/1-1.0.0');
  write(join(backup, 'nexum.db'), 'data');
  write(join(backup, 'integrations/lamp/1.0.0_aa/dist/index.js'), 'code');
  const fields = { kind: 'update', from: '1.0.0', to: '1.1.0', backup: '1-1.0.0', restore: '', aside: '', starts: '0', reason: '', ...mark };
  write(join(data, 'updates/pending'), Object.entries(fields).map(([key, value]) => `${key}=${value}\n`).join(''));
  const read = (...path: string[]) => {
    const file = join(folder, ...path);
    return existsSync(file) ? readFileSync(file, 'utf8').trim() : undefined;
  };
  const env = {
    NEXUM_VERSIONS_PATH: toShellPath(versions),
    NEXUM_DATA_PATH: toShellPath(data),
    NEXUM_CONFIRM_SECONDS: '30',
    NEXUM_PAUSE_SECONDS: '0',
  };
  return {
    folder,
    versions,
    data,
    backup,
    read,
    outcome: () => readFields(join(data, 'updates/outcome')),
    start: (changes: Record<string, string> = {}) => runBash([SCRIPT], { ...env, ...changes }),
    startCut: (cut: number) => runBash(['-c', CUTTER, SCRIPT], { ...env, CUT: String(cut) }),
  };
}

describe.skipIf(!HAS_BASH)('the start script', { timeout: 120_000 }, () => {
  it('starts the current version and tells it where it is', async () => {
    const layout = makeLayout(WORKS);
    rmSync(join(layout.data, 'updates/pending'));
    expect(await layout.start()).toMatchObject({ code: 0, output: '' });
    expect(layout.read('data/seen')).toBe(toShellPath(layout.versions));
  });

  it('puts a new version in place, once', async () => {
    const layout = makeLayout(WORKS);
    expect((await layout.start()).code).toBe(0);
    expect(layout.read('versions/current')).toBe('1.1.0');
    expect(layout.read('data/nexum.db')).toBe('converted');
    expect(layout.outcome()).toBeUndefined();
    expect(layout.read('data/updates/backups/1-1.0.0/nexum.db')).toBe('data');
  });

  it('puts the one before back, with its data, when the new one ends twice without having confirmed', async () => {
    const layout = makeLayout(BREAKS);
    expect((await layout.start()).code).toBe(1);
    expect(layout.read('data/nexum.db')).toBe('converted');
    expect((await layout.start()).code).toBe(1);
    const last = await layout.start();
    expect(last).toMatchObject({ code: 0, output: expect.stringContaining('going back to 1.0.0') });
    expect(layout.read('versions/current')).toBe('1.0.0');
    expect(layout.read('data/nexum.db')).toBe('data');
    expect(existsSync(join(layout.data, 'nexum.db-wal'))).toBe(false);
    expect(layout.read('data/integrations/lamp/1.0.0_aa/dist/index.js')).toBe('code');
    expect(existsSync(join(layout.versions, '1.1.0'))).toBe(false);
    expect(layout.outcome()).toEqual({ result: 'undone', kind: 'update', from: '1.0.0', to: '1.1.0', reason: 'did_not_start', data: 'restored' });
    expect(layout.read('data/history.db')).toBe('curves');
  });

  it('ends one that starts and never confirms', async () => {
    const layout = makeLayout(`${CONVERT}trap 'exit 0' TERM; while :; do sleep 0.2; done\n`);
    expect((await layout.start({ NEXUM_CONFIRM_SECONDS: '1' })).output).toContain('has not confirmed');
    expect((await layout.start()).code).toBe(0);
    expect(layout.outcome()).toMatchObject({ result: 'undone', reason: 'not_confirmed', data: 'restored' });
    expect(layout.read('data/nexum.db')).toBe('data');
  });

  it('does not touch the data for a version whose files are missing', async () => {
    const layout = makeLayout(WORKS);
    rmSync(join(layout.versions, '1.1.0/bin'), { recursive: true });
    expect((await layout.start()).code).toBe(0);
    expect(layout.outcome()).toMatchObject({ result: 'undone', reason: 'files_missing' });
    expect(layout.read('data/nexum.db')).toBe('data');
  });

  it('says when the backup is missing, and keeps the data there is', async () => {
    const layout = makeLayout(BREAKS);
    rmSync(layout.backup, { recursive: true });
    for (let start = 0; start < 3; start += 1) await layout.start();
    expect(layout.outcome()).toMatchObject({ result: 'undone', data: 'lost' });
    expect(layout.read('data/nexum.db')).toBe('converted');
  });

  it('returns to a version with the data it left, and puts aside a history it cannot read', async () => {
    const layout = makeLayout(STARTED + CONFIRM(''), { kind: 'return', restore: '0-1.1.0', aside: 'history' });
    write(join(layout.data, 'updates/backups/0-1.1.0/nexum.db'), 'old data');
    write(join(layout.data, 'nexum.db-wal'), 'of the present one');
    expect((await layout.start()).code).toBe(0);
    expect(layout.read('data/nexum.db')).toBe('old data');
    expect(existsSync(join(layout.data, 'nexum.db-wal'))).toBe(false);
    expect(existsSync(join(layout.data, 'history.db'))).toBe(false);
    expect(readdirSync(layout.backup).sort()).toEqual(['history.db', 'history.db-wal', 'integrations', 'nexum.db']);
  });

  it('undoes a return that does not work, and keeps both versions', async () => {
    const layout = makeLayout(BREAKS, { kind: 'return', restore: '0-1.1.0', aside: 'history' });
    write(join(layout.data, 'updates/backups/0-1.1.0/nexum.db'), 'old data');
    for (let start = 0; start < 3; start += 1) await layout.start();
    expect(layout.outcome()).toMatchObject({ result: 'undone', kind: 'return', data: 'restored' });
    expect(layout.read('data/nexum.db')).toBe('data');
    expect(layout.read('data/history.db')).toBe('curves');
    expect(layout.read('data/history.db-wal')).toBe('last curves');
    expect(existsSync(join(layout.versions, '1.1.0'))).toBe(true);
    expect(layout.read('data/updates/backups/0-1.1.0/nexum.db')).toBe('old data');
  });

  it('starts the previous version when the current one is damaged, and stops without a rush when there is none', async () => {
    const layout = makeLayout(WORKS);
    rmSync(join(layout.data, 'updates/pending'));
    write(join(layout.versions, 'current'), '1.1.0\n');
    write(join(layout.versions, 'previous'), '1.0.0\n');
    rmSync(join(layout.versions, '1.1.0/release.json'));
    expect((await layout.start()).code).toBe(0);
    expect(layout.outcome()).toMatchObject({ result: 'replaced', from: '1.0.0', to: '1.1.0' });
    rmSync(join(layout.versions, '1.0.0/release.json'));
    const before = performance.now();
    expect(await layout.start({ NEXUM_PAUSE_SECONDS: '1' })).toMatchObject({ code: 1, output: expect.stringContaining('run the installer again') });
    expect(performance.now() - before).toBeGreaterThan(1_000);
  });

  it.each([
    ['nonsense', {}, 'what is this'],
    ['a path instead of a version', { to: '../../elsewhere' }, undefined],
    ['a path instead of a backup', { backup: '../..' }, undefined],
    ['a command', { to: '$(touch x)' }, undefined],
  ])('puts aside a mark that holds %s, and starts the current version', async (_name, mark, text) => {
    const layout = makeLayout(WORKS, mark);
    if (text) write(join(layout.data, 'updates/pending'), text);
    expect(await layout.start()).toMatchObject({ code: 0, output: expect.stringContaining('cannot be read') });
    expect(layout.read('versions/current')).toBe('1.0.0');
    expect(layout.read('data/nexum.db')).toBe('data');
    expect(existsSync(join(layout.data, 'updates/pending'))).toBe(false);
  });

  it.each([
    ['an update that works', WORKS, {}, { current: '1.1.0', data: 'converted' }],
    ['an update that has to be undone', BREAKS, { starts: '2' }, { current: '1.0.0', data: 'data' }],
    ['a return', STARTED + CONFIRM(''), { kind: 'return', restore: '0-1.1.0', aside: 'history' }, { current: '1.1.0', data: 'old data' }],
    ['a return that has to be undone', BREAKS, { kind: 'return', restore: '0-1.1.0', aside: 'history', starts: '2' }, { current: '1.0.0', data: 'data' }],
  ])('goes through %s whatever the step a power failure cuts', async (_name, main, mark, expected) => {
    /** False once the script went to its end without being cut. */
    const goThrough = async (cut: number): Promise<boolean> => {
      const layout = makeLayout(main, mark);
      write(join(layout.data, 'updates/backups/0-1.1.0/nexum.db'), 'old data');
      if ('starts' in mark) {
        // As the version that did not work left everything.
        write(join(layout.data, 'nexum.db'), 'converted');
        write(join(layout.data, 'nexum.db-wal'), 'more');
        write(join(layout.versions, 'current'), '1.1.0\n');
        if ('kind' in mark) {
          for (const file of ['history.db', 'history.db-wal']) {
            write(join(layout.backup, file), layout.read('data', file)!);
            write(join(layout.data, file), 'begun again');
          }
        }
      }
      if ((await layout.startCut(cut)).code === 0) return false;
      const where = `cut ${cut}`;
      expect((await layout.start()).code, where).toBe(0);
      expect(layout.read('versions/current'), where).toBe(expected.current);
      expect(layout.read('data/nexum.db'), where).toBe(expected.data);
      expect(existsSync(join(layout.data, 'updates/pending')), where).toBe(false);
      if ('starts' in mark) {
        expect(existsSync(join(layout.data, 'nexum.db-wal')), where).toBe(false);
        expect(layout.read('data/history.db'), where).toBe('curves');
        expect(layout.read('data/history.db-wal'), where).toBe('last curves');
        expect(layout.outcome(), where).toMatchObject({ result: 'undone', data: 'restored' });
      }
      return true;
    };
    let cuts = 0;
    for (let isOver = false; !isOver && cuts < 60; ) {
      // Several at once: starting a shell is slow on some systems.
      const wereCut = await Promise.all(Array.from({ length: 4 }, (_, index) => goThrough(cuts + index + 1)));
      cuts += wereCut.filter(Boolean).length;
      isOver = wereCut.includes(false);
    }
    expect(cuts).toBeLessThan(60);
    expect(cuts).toBeGreaterThan(3);
  });
});
