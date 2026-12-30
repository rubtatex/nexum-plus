import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Auth } from '../src/access/accounts.ts';
import type { AcceptedCommand } from '../src/devices/commands.ts';
import type { Device } from '../src/devices/device.ts';
import type { DeviceRegistry } from '../src/devices/registry.ts';
import { Clock, type Jump } from '../src/history/clock.ts';
import { CurveRecorder } from '../src/history/curve-recorder.ts';
import { HistoryFile, problemOf } from '../src/history/history-file.ts';
import { LogRecorder } from '../src/history/log-recorder.ts';
import { COARSE_MS, DAY, FINE_MS, HOUR, MINUTE, SECOND, type LogLine, type Point, type SeriesInfo } from '../src/history/model.ts';
import { chooseStep, resample, toReadPoints } from '../src/history/resample.ts';

const NOW = Date.UTC(2026, 11, 1, 12);

const SERIES: SeriesInfo = { device: 'box', source: 'capability', key: 'level', name: 'Level', kind: 'level', unit: '%', min: 0, max: 100 };

const LINE: LogLine = {
  id: 1, at: NOW, until: NOW, kind: 'command', deviceId: 'box', deviceName: 'Box', capability: 'level', capabilityName: 'Level', unit: '%',
  first: 1, last: 2, lowest: 1, highest: 2, count: 2, durationMs: null, limitedCount: 0, limitedBy: null, requested: null, failedCount: 0,
  patternPoints: null, patternLoop: null, patternWith: null, by: 'account', accountId: 'u', accountName: 'Someone', tokenId: null, tokenName: null,
  byAutomationId: null, byAutomationName: null, trigger: null, automationId: null, automationName: null, run: null, outcome: 'accepted', code: null,
};

const line = (id: number, about: Partial<LogLine> = {}): LogLine => ({ ...LINE, id, ...about });
const point = (at: number, value: number, last: number | null = value): Point => ({ at, lowest: value, highest: value, mean: value, last });

function makePath(): string {
  const folder = mkdtempSync(join(tmpdir(), 'nexum-history-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  return join(folder, 'history.db');
}

function openFile({ path = makePath(), maxBytes = 1e9 } = {}) {
  const file = new HistoryFile(path, { maxBytes });
  const opened = file.open();
  onTestFinished(() => file.close());
  const run = <T>(steps: Generator<void, T>): T => {
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
    }
  };
  return {
    path,
    file,
    opened,
    run,
    write: (lines: LogLine[], points: Point[] = [], series = SERIES) =>
      file.write({ lines, curves: points.length > 0 ? [{ series, points, isInterrupted: false }] : [] }),
    read: (from: number, to: number, count = 2_000, now = to) => file.readPoints({ series: SERIES, from, to, count, now, waiting: [] }),
    ids: (filter = {}) => file.readLines({ limit: 200, ...filter }).map(({ id }) => id),
    tidy: (now: number, days: number, isWhole = false) => run(file.tidy({ now, keepMs: days * DAY, isWhole })),
  };
}

describe('points put together', () => {
  it('holds a value until the next point, and counts each for as long as it lasted', () => {
    const buckets = resample([{ ...point(20_000, 10), widthMs: FINE_MS }], { from: 0, to: 40_000, stepMs: 40_000, carried: 2 });
    expect(toReadPoints(buckets, 40_000, 0, 40_000)).toEqual([{ at: 0, lowest: 2, highest: 10, mean: 6, last: 10 }]);
  });

  it('shows a gap as one empty point', () => {
    const stretches = [{ ...point(0, 5, null), widthMs: FINE_MS }, { ...point(50_000, 7), widthMs: FINE_MS }];
    const points = toReadPoints(resample(stretches, { from: 0, to: 70_000, stepMs: FINE_MS, carried: null }), FINE_MS, 0, 70_000);
    expect(points.map(({ at, last, lowest }) => [at, lowest, last])).toEqual([[0, 5, null], [10_000, null, null], [50_000, 7, 7], [60_000, 7, 7]]);
  });

  it.each([10, 299, 300, 2_000])('never gives more than %i', (count) => {
    for (const from of [1, 9_999, 123_456_789]) {
      for (const length of [1, 60_000, 30 * DAY + 7]) {
        const step = chooseStep(from, from + length, count, true);
        expect(toReadPoints(new Map(), step, from, from + length).length).toBeLessThanOrEqual(count);
        expect(Math.ceil((from + length) / step) - Math.floor(from / step)).toBeLessThanOrEqual(count);
      }
    }
  });
});

describe('the file', () => {
  it('gives lines back as they were, from the latest, and replaces one that changed', () => {
    const { write, file, ids } = openFile();
    const full = line(3, { first: true, last: 'text', requested: 12.5, patternLoop: false, patternPoints: 3, deviceName: `'; DROP TABLE lines; --` });
    write([line(1), line(2), full]);
    write([line(2, { count: 9 })]);
    expect(ids()).toEqual([3, 2, 1]);
    const [last, second] = file.readLines({ limit: 200 });
    expect(last).toEqual(full);
    expect(second!.count).toBe(9);
  });

  it('filters, binding what is asked for', () => {
    const { write, ids } = openFile();
    write([
      line(1, { at: NOW - HOUR, until: NOW - HOUR }),
      line(2, { deviceId: 'other', capability: 'light' }),
      line(3, { by: 'token', tokenId: 't' }),
      line(4, { kind: 'automation_ended', automationId: 'a', run: 'r', outcome: 'failed' }),
      line(5, { outcome: 'refused', accountId: 'v' }),
    ]);
    expect(ids({ device: 'other' })).toEqual([2]);
    expect(ids({ device: `box' OR '1'='1` })).toEqual([]);
    expect(ids({ capability: 'light' })).toEqual([2]);
    expect(ids({ account: 'v' })).toEqual([5]);
    expect(ids({ token: 't' })).toEqual([3]);
    expect(ids({ automation: 'a', run: 'r' })).toEqual([4]);
    expect(ids({ kinds: ['automation_ended', 'pattern'] })).toEqual([4]);
    expect(ids({ outcomes: ['failed', 'refused'] })).toEqual([5, 4]);
    expect(ids({ to: NOW - 1 })).toEqual([1]);
    expect(ids({ from: NOW, before: 4 })).toEqual([3, 2]);
    expect(ids({ limit: 2 })).toHaveLength(3);
  });

  it('writes everything or nothing', () => {
    const { write, ids, file } = openFile();
    expect(() => write([line(1), { ...line(2), count: undefined as never }], [])).toThrow();
    const broken = [point(0, 1), { ...point(FINE_MS, 1), lowest: null as never }];
    expect(() => write([line(3)], broken)).toThrow();
    expect(ids()).toEqual([]);
    expect(file.listSeries(undefined)).toEqual([]);
    write([line(3)], [point(0, 1)]);
    expect(file.listSeries('box')).toMatchObject([{ key: 'level', firstAt: 0, lastAt: 0 }]);
  });

  it('ends what was cut short at the latest time it knows', () => {
    const { write, path, file } = openFile();
    write([line(7, { until: NOW + MINUTE })], [point(NOW, 40)]);
    file.close();
    const again = openFile({ path });
    expect(again.opened).toEqual({ lastId: 7, newestAt: NOW + MINUTE, devices: ['box'] });
    const { points } = again.read(NOW, NOW + 2 * MINUTE);
    expect(points.at(-1)).toMatchObject({ at: NOW + MINUTE + FINE_MS, last: null, lowest: null });
    expect(points[5]).toMatchObject({ last: 40 });
  });

  it('removes what is too old, but not a value that has not changed since', () => {
    const { write, tidy, ids, read, file } = openFile();
    write([line(1, { at: NOW - 40 * DAY }), line(2, { at: NOW - DAY })], [point(NOW - 40 * DAY, 30)]);
    for (let pass = 0; pass < 12; pass += 1) tidy(NOW, 30);
    expect(ids()).toEqual([2]);
    expect(read(NOW - HOUR, NOW).points.at(-1)).toMatchObject({ last: 30 });
    expect(file.status().oldestPointAt).toBeGreaterThanOrEqual(NOW - 31 * DAY);
  });

  it('takes a day at most off the oldest end when the clock jumps, and the rest when someone chose so', () => {
    const { write, tidy, ids } = openFile();
    write(Array.from({ length: 10 }, (_, index) => line(index + 1, { at: NOW + index * DAY })), [point(NOW, 1), point(NOW + 9 * DAY, 2)]);
    tidy(NOW + 400 * DAY, 30);
    expect(ids()).toHaveLength(9);
    tidy(0, 30);
    expect(ids()).toHaveLength(9);
    tidy(NOW + 11 * DAY, 7, true);
    expect(ids()).toEqual([10, 9, 8, 7, 6, 5]);
  });

  it('makes old curves coarser without losing the lowest and the highest', () => {
    const { write, tidy, read, path } = openFile();
    const start = NOW - 3 * DAY;
    const points = Array.from({ length: 360 }, (_, index) => point(start + index * FINE_MS, index % 50));
    write([], points);
    const before = read(start, start + HOUR, 10);
    for (let pass = 0; pass < 4; pass += 1) tidy(NOW, 30);
    const db = new DatabaseSync(path, { readOnly: true });
    expect(db.prepare('SELECT (SELECT count(*) FROM fine) AS fine, (SELECT count(*) FROM coarse) AS coarse').get()).toEqual({ fine: 0, coarse: 12 });
    db.close();
    const after = read(start, start + HOUR, 12);
    expect(after.stepMs).toBe(COARSE_MS);
    expect(Math.max(...after.points.map(({ highest }) => highest!))).toBe(Math.max(...before.points.map(({ highest }) => highest!)));
    expect(Math.min(...after.points.map(({ lowest }) => lowest!))).toBe(0);
    expect(after.points.at(-1)!.last).toBe(before.points.at(-1)!.last);
  });

  it('stays under its size, from the oldest', () => {
    const { write, tidy, ids, file, path } = openFile({ maxBytes: 300_000 });
    for (let day = 0; day < 10; day += 1) {
      write(Array.from({ length: 300 }, (_, index) => line(day * 300 + index + 1, { at: NOW + day * DAY })));
    }
    tidy(NOW + 10 * DAY, 365);
    const left = ids({ limit: 5_000 });
    expect(left[0]).toBe(3_000);
    expect(left.length).toBeGreaterThan(300);
    expect(file.status().oldestLineAt).toBeGreaterThan(NOW);
    file.close();
    expect(statSync(path).size).toBeLessThanOrEqual(300_000);
  });

  it('erases on request, for good, and says how much', () => {
    const { write, run, file, ids, path } = openFile();
    const other = { ...SERIES, device: 'other' };
    write([line(1, { at: NOW - DAY, accountName: 'SECRET-NAME' }), line(2), line(3, { deviceId: 'other' })], [point(NOW - DAY, 1), point(NOW, 2)]);
    write([], [point(NOW, 3)], other);
    expect(run(file.erase({ what: 'before', before: NOW - HOUR }))).toEqual({ lines: 1, points: 1 });
    expect(ids()).toEqual([3, 2]);
    for (const suffix of ['', '-wal']) expect(readFileSync(path + suffix).includes('SECRET-NAME')).toBe(false);
    expect(run(file.erase({ what: 'device', device: 'other' }))).toEqual({ lines: 1, points: 1 });
    expect(file.listSeries(undefined).map(({ device }) => device)).toEqual(['box']);
    expect(run(file.erase({ what: 'everything' }))).toMatchObject({ lines: 1 });
    expect(ids()).toEqual([]);
    write([line(4)]);
    expect(ids()).toEqual([4]);
  });

  it('says what is wrong, and erasing everything makes a new file', () => {
    const path = makePath();
    writeFileSync(path, 'this is no database, and it is long enough to be taken for one'.repeat(100));
    const file = new HistoryFile(path, { maxBytes: 1e9 });
    onTestFinished(() => file.close());
    const problem = (work: () => unknown) => {
      try {
        work();
      } catch (error) {
        return problemOf(error);
      }
      return null;
    };
    expect(problem(() => file.open())).toBe('damaged');
    expect(file.erase({ what: 'everything' }).next()).toEqual({ done: true, value: { lines: 0, points: 0 } });
    file.write({ lines: [line(1)], curves: [] });
    expect(file.readLines({ limit: 1 })).toHaveLength(1);

    const later = makePath();
    const db = new DatabaseSync(later);
    db.exec('PRAGMA user_version = 99');
    db.close();
    expect(problem(() => new HistoryFile(later, { maxBytes: 1 }).open())).toBe('newer_version');

    const folder = makePath();
    mkdirSync(folder);
    expect(problem(() => new HistoryFile(folder, { maxBytes: 1 }).open())).toBe('not_writable');
    expect(problemOf({ errcode: 13 })).toBe('disk_full');
    expect(problemOf(new Error('?'))).toBe('unavailable');
  });
});

describe('with a clock', () => {
  beforeEach(() => void vi.useFakeTimers({ now: NOW }));
  afterEach(() => void vi.useRealTimers());
  const pass = (ms: number) => void vi.advanceTimersByTime(ms);

  describe('the time', () => {
    it('does not go back a little, and says when it jumps', () => {
      const jumps: Jump[] = [];
      const clock = new Clock((jump) => jumps.push(jump));
      pass(SECOND);
      expect(clock.now()).toBe(NOW + SECOND);
      vi.setSystemTime(NOW - 4 * SECOND);
      expect(clock.now()).toBe(NOW + SECOND);
      expect(jumps).toEqual([]);
      vi.setSystemTime(NOW - DAY);
      expect(clock.now()).toBe(NOW - DAY);
      expect(jumps).toMatchObject([{ isCorrection: false }]);
      expect(clock.isDoubtful).toBe(false);
    });

    it('doubts a time that was already past, until it is set or for ten minutes', () => {
      const jumps: Jump[] = [];
      const clock = new Clock((jump) => jumps.push(jump));
      clock.noteReached(NOW + HOUR);
      expect(clock.isDoubtful).toBe(true);
      vi.setSystemTime(NOW + 2 * HOUR);
      clock.now();
      expect(jumps).toEqual([{ byMs: 2 * HOUR, isCorrection: true }]);
      expect(clock.isDoubtful).toBe(false);

      vi.setSystemTime(0);
      const other = new Clock(() => {});
      expect(other.isDoubtful).toBe(true);
      pass(11 * MINUTE);
      expect(other.isDoubtful).toBe(false);
    });
  });

  describe('curves', () => {
    const attributes = [{ key: 'heat', name: 'Heat', kind: 'number' }, { key: 'state', name: 'State', kind: 'text' }];
    const capabilities = [{ key: 'level', name: 'Level', kind: 'level', min: 0, max: 100, unit: '%' }, { key: 'light', name: 'Light', kind: 'toggle' }, { key: 'beep', name: 'Beep', kind: 'action' }];
    const device = { id: 'box', descriptor: { attributes, capabilities } } as unknown as Device;
    const start = () => {
      const recorder: CurveRecorder = new CurveRecorder(new Clock((jump) => recorder.jump(jump, Date.now())), () => {});
      return { recorder, note: (key: string, value: number | boolean | string | null) => recorder.note(device, key === 'heat' || key === 'state' ? 'attribute' : 'capability', key, value) };
    };

    it('keep a point for each bucket in which a value changed, and none otherwise', () => {
      const { recorder, note } = start();
      note('level', 10);
      pass(5 * SECOND);
      note('level', 30);
      pass(HOUR);
      for (let index = 0; index < 100; index += 1) note('level', 30);
      const [curve] = recorder.takeWaiting();
      expect(curve!.points).toEqual([{ at: NOW, lowest: 10, highest: 30, mean: 20, last: 30 }]);
      expect(recorder.hasActive).toBe(false);
      recorder.finish(true);
      expect(recorder.takeWaiting(true)).toEqual([]);
    });

    it('take a switch as 0 or 1, and leave texts and actions out', () => {
      const { recorder, note } = start();
      note('light', true);
      note('state', 'on');
      note('beep', null);
      expect(recorder.takeWaiting(true).map(({ series, points }) => [series.key, series.max, points[0]!.last])).toEqual([['light', 1, 1]]);
    });

    it('end when nobody knows any more', () => {
      const { recorder, note } = start();
      note('heat', 20);
      note('heat', null);
      expect(recorder.takeWaiting(true)[0]!.points).toMatchObject([{ lowest: 20, last: null }]);
    });

    it('wait for the file, up to a point, then say that they were interrupted', () => {
      const { recorder, note } = start();
      note('level', 1);
      pass(FINE_MS);
      expect(recorder.takeWaiting()).toHaveLength(1);
      recorder.finish(false);
      expect(recorder.takeWaiting()[0]!.points).toHaveLength(1);
      recorder.finish(false);
      for (let index = 0; index < 20_001; index += 1) {
        note('level', index % 2);
        pass(FINE_MS);
      }
      recorder.takeWaiting();
      recorder.finish(false);
      note('level', 50);
      expect(recorder.takeWaiting(true)[0]).toMatchObject({ isInterrupted: true, points: [{ last: 50 }] });
    });

    it('stop at the former time and go on at the new one when the clock jumps', () => {
      const { recorder, note } = start();
      note('level', 40);
      pass(FINE_MS);
      vi.setSystemTime(NOW + DAY);
      note('level', 50);
      expect(recorder.takeWaiting(true)[0]!.points).toMatchObject([{ at: NOW, last: 40 }, { at: NOW + FINE_MS, last: null }, { at: NOW + DAY, lowest: 40, last: 50 }]);
    });
  });

  describe('lines', () => {
    const start = () => {
      const devices = {
        find: (id: string) => (id === 'box' ? { name: 'Box', findCapability: (key: string) => (key === 'level' ? { name: 'Level', unit: '%' } : undefined) } : undefined),
      } as unknown as DeviceRegistry;
      const recorder: LogRecorder = new LogRecorder({ clock: new Clock(() => {}), devices, nameOfAutomation: () => 'Evening', onWaiting: () => {}, onLine: () => {} });
      const auth = (id = 'u') => ({ user: { id, displayName: id.toUpperCase() }, credential: { kind: 'session', id: 's' }, tokenName: null }) as unknown as Auth;
      const accept = (applied: number, about: Partial<AcceptedCommand> = {}, who = auth()) => {
        const command = { device: 'box', capability: 'level', requested: applied, applied, limitedBy: null, durationMs: null, ...about } as AcceptedCommand;
        recorder.onAccepted(command, { kind: 'command', auth: who });
        return command;
      };
      const refuse = (device = 'box', code = 'general_stop_active') => recorder.onRefused({ kind: 'command', device, capability: 'level', requested: 5, code }, auth());
      const all = () => {
        recorder.settle(true);
        return recorder.listUnwritten({ limit: 0 }).sort((a, b) => a.id - b.id);
      };
      return { recorder, accept, refuse, all, auth };
    };

    it('gather what follows', () => {
      const { accept, all } = start();
      for (const value of [10, 50, 5, 20]) {
        accept(value);
        pass(SECOND);
      }
      expect(all()).toMatchObject([{ first: 10, last: 20, lowest: 5, highest: 50, count: 4, at: NOW, until: NOW + 3 * SECOND, by: 'account', accountName: 'U', unit: '%' }]);
    });

    it('begin again after five seconds without anything, and after a minute', () => {
      const { accept, all } = start();
      accept(1);
      pass(5_001);
      accept(2);
      for (let index = 0; index < 100; index += 1) {
        pass(SECOND);
        accept(3);
      }
      expect(all().map(({ count }) => count)).toEqual([1, 61, 40]);
    });

    it('keep authors, runs and refusals apart', () => {
      const { accept, refuse, all, auth } = start();
      accept(1);
      accept(2, {}, auth('v'));
      accept(3, { automation: { id: 'evening', run: 'r1' } });
      accept(4, { automation: { id: 'evening', run: 'r2' } });
      refuse();
      refuse();
      refuse('box', 'forbidden');
      accept(5);
      expect(all().map(({ outcome, code, by, count, run }) => [outcome, code, by, count, run])).toEqual([
        ['accepted', null, 'account', 2, null],
        ['accepted', null, 'account', 1, null],
        ['accepted', null, 'automation', 1, 'r1'],
        ['accepted', null, 'automation', 1, 'r2'],
        ['refused', 'general_stop_active', 'account', 2, null],
        ['refused', 'forbidden', 'account', 1, null],
      ]);
    });

    it('tell what was limited, and what failed even later', () => {
      const { recorder, accept, all } = start();
      const command = accept(80, { requested: 95, limitedBy: 'user' as never });
      expect(all()).toMatchObject([{ outcome: 'limited', limitedCount: 1, requested: 95, last: 80 }]);
      recorder.takeWaiting();
      recorder.finish(true);
      recorder.onFailed(command, 'delivery_failed');
      expect(recorder.takeWaiting()).toMatchObject([{ outcome: 'failed', failedCount: 1, code: 'delivery_failed' }]);
    });

    it('are one for all that does not exist, and few whatever is thrown at them', () => {
      const { recorder, refuse, all } = start();
      for (let index = 0; index < 10_000; index += 1) refuse(`nothing-${index}`, 'unknown_device');
      expect(all()).toMatchObject([{ count: 10_000, deviceName: null }]);
      for (let index = 0; index < 10_000; index += 1) refuse('box', `code-${index}`);
      expect(recorder.waiting).toBeLessThan(10);
      const lines = all();
      expect(lines.length).toBeLessThanOrEqual(602);
      expect(lines.reduce((total, { count }) => total + count, 0)).toBe(20_000);
      expect(lines.at(-1)).toMatchObject({ kind: 'not_kept', accountId: 'u' });
    });

    it('are lost from the oldest, and say so, when the file takes none', () => {
      const { recorder, accept, all } = start();
      for (let index = 0; index < 6_000; index += 1) {
        accept(index);
        pass(6 * SECOND);
      }
      expect(recorder.waiting).toBeLessThanOrEqual(5_000);
      const lines = all();
      expect(lines[0]!.kind).toBe('not_kept');
      expect(lines.reduce((total, { count }) => total + count, 0)).toBe(6_000);
    });

    it('follow those of the file', () => {
      const { recorder, accept, all } = start();
      accept(1);
      recorder.settle(true);
      recorder.continueFrom(41);
      accept(2);
      expect(all().map(({ id }) => id)).toEqual([42, 43]);
    });
  });
});
