import { rmSync, statSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import type { CapabilityValue } from '@nexumplus/sdk';
import type { Migration } from '../storage/migrations.ts';
import { migrate } from '../storage/sqlite.ts';
import {
  COARSE_MS,
  DAY,
  FINE_KEPT_MS,
  FINE_MS,
  HistoryError,
  HOUR,
  type Batch,
  type Erased,
  type Erasure,
  type FileStatus,
  type HistoryProblem,
  type LineFilter,
  type LogLine,
  type Opened,
  type Point,
  type PointsAnswer,
  type PointsQuery,
  type SeriesId,
  type SeriesInfo,
  type SeriesPoints,
  type SeriesRange,
} from './model.ts';
import { chooseStep, floorTo, meanOf, resample, toReadPoints, type Stretch } from './resample.ts';

/** Rows changed at once: between two such steps, whoever waits for an answer gets it. */
const STEP_ROWS = 2_000;
/** What goes at once when the file is too large. */
const EXCESS_MS = 6 * HOUR;

const curveTable = (name: string) => `
      CREATE TABLE ${name} (
        series INTEGER NOT NULL,
        at INTEGER NOT NULL,
        lowest REAL NOT NULL,
        highest REAL NOT NULL,
        mean REAL NOT NULL,
        last REAL,
        PRIMARY KEY (series, at)
      ) STRICT, WITHOUT ROWID;`;

/** Of this file, which has nothing to do with the main database. */
const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'log and curves',
    sql: `
      -- first, last and requested are JSON.
      CREATE TABLE lines (
        id INTEGER PRIMARY KEY,
        at INTEGER NOT NULL,
        until INTEGER NOT NULL,
        kind TEXT NOT NULL,
        device_id TEXT,
        device_name TEXT,
        capability TEXT,
        capability_name TEXT,
        unit TEXT,
        first TEXT,
        last TEXT,
        lowest REAL,
        highest REAL,
        count INTEGER NOT NULL,
        duration_ms REAL,
        limited_count INTEGER NOT NULL,
        limited_by TEXT,
        requested TEXT,
        failed_count INTEGER NOT NULL,
        pattern_points INTEGER,
        pattern_loop INTEGER,
        pattern_with TEXT,
        by TEXT,
        account_id TEXT,
        account_name TEXT,
        token_id TEXT,
        token_name TEXT,
        by_automation_id TEXT,
        by_automation_name TEXT,
        trigger TEXT,
        automation_id TEXT,
        automation_name TEXT,
        run TEXT,
        outcome TEXT,
        code TEXT
      ) STRICT;
      CREATE INDEX lines_at ON lines (at);
      CREATE INDEX lines_device ON lines (device_id, id) WHERE device_id IS NOT NULL;
      CREATE INDEX lines_automation ON lines (automation_id, id) WHERE automation_id IS NOT NULL;

      CREATE TABLE series (
        id INTEGER PRIMARY KEY,
        device TEXT NOT NULL,
        source TEXT NOT NULL,
        key TEXT NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        unit TEXT,
        min REAL,
        max REAL,
        UNIQUE (device, source, key)
      ) STRICT;
      -- Only the buckets in which a value changed. last is NULL when nobody knew it any more.
${curveTable('fine')}
${curveTable('coarse')}
    `,
  },
];

/** Of the files this version writes, and the latest it can read. */
export const HISTORY_FORMAT = MIGRATIONS.at(-1)!.version;

const COLUMNS: Record<keyof LogLine, string> = {
  id: 'id',
  at: 'at',
  until: 'until',
  kind: 'kind',
  deviceId: 'device_id',
  deviceName: 'device_name',
  capability: 'capability',
  capabilityName: 'capability_name',
  unit: 'unit',
  first: 'first',
  last: 'last',
  lowest: 'lowest',
  highest: 'highest',
  count: 'count',
  durationMs: 'duration_ms',
  limitedCount: 'limited_count',
  limitedBy: 'limited_by',
  requested: 'requested',
  failedCount: 'failed_count',
  patternPoints: 'pattern_points',
  patternLoop: 'pattern_loop',
  patternWith: 'pattern_with',
  by: 'by',
  accountId: 'account_id',
  accountName: 'account_name',
  tokenId: 'token_id',
  tokenName: 'token_name',
  byAutomationId: 'by_automation_id',
  byAutomationName: 'by_automation_name',
  trigger: 'trigger',
  automationId: 'automation_id',
  automationName: 'automation_name',
  run: 'run',
  outcome: 'outcome',
  code: 'code',
};
const FIELDS = Object.keys(COLUMNS) as (keyof LogLine)[];
const quote = (column: string) => `"${column}"`;

type Row = Record<string, SQLInputValue>;
type Table = 'fine' | 'coarse';
const TABLES: readonly { name: Table; widthMs: number }[] = [
  { name: 'coarse', widthMs: COARSE_MS },
  { name: 'fine', widthMs: FINE_MS },
];

/**
 * The file of the log and of the curves. Everything here waits for the disk, so it runs in a thread of its own: see
 * `history-worker.ts`. What takes long is done in steps, a generator that may be left alone between two of them.
 */
export class HistoryFile {
  readonly #path: string;
  readonly #maxBytes: number;
  #db: DatabaseSync | undefined;
  readonly #statements = new Map<string, StatementSync>();
  /** By device, source and key. */
  #series = new Map<string, SeriesInfo & { id: number }>();

  constructor(path: string, { maxBytes }: { maxBytes: number }) {
    this.#path = path;
    this.#maxBytes = maxBytes;
  }

  open(): Opened {
    if (!this.#db) {
      const db = new DatabaseSync(this.#path);
      try {
        // Before the first table: without it, a file never becomes smaller. WAL and NORMAL: no flush at each write.
        db.exec(`
          PRAGMA auto_vacuum = INCREMENTAL;
          PRAGMA journal_mode = WAL;
          PRAGMA synchronous = NORMAL;
          PRAGMA busy_timeout = 1000;
          PRAGMA journal_size_limit = 4194304;
        `);
        if ((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version > MIGRATIONS.at(-1)!.version) {
          throw new HistoryError('newer_version', 'The file was written by a later version of the server');
        }
        migrate(db, MIGRATIONS);
        this.#db = db;
        this.#readSeries();
        return this.#endAfterCrash();
      } catch (error) {
        this.#db = undefined;
        this.#statements.clear();
        db.close();
        throw error;
      }
    }
    return this.#endAfterCrash();
  }

  close(): void {
    this.#statements.clear();
    this.#series.clear();
    this.#db?.close();
    this.#db = undefined;
  }

  /** Writes everything or nothing. A line written before is replaced. */
  write({ lines, curves }: Batch): void {
    try {
      this.#transaction(() => {
        const columns = FIELDS.map((field) => quote(COLUMNS[field]));
        const insert = this.#statement(`INSERT OR REPLACE INTO lines (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
        for (const line of lines) insert.run(...FIELDS.map((field) => toColumn(field, line[field])));
        for (const curve of curves) this.#writeCurve(curve);
      });
    } catch (error) {
      // A series made in there was undone.
      this.#readSeries();
      throw error;
    }
  }

  /** From the latest. One more than the limit when there are more. */
  readLines(filter: LineFilter): LogLine[] {
    const conditions: string[] = [];
    const values: SQLInputValue[] = [];
    const add = (condition: string, ...given: SQLInputValue[]) => {
      conditions.push(condition);
      values.push(...given);
    };
    if (filter.before !== undefined) add('id < ?', filter.before);
    for (const [column, value] of [
      ['device_id', filter.device],
      ['capability', filter.capability],
      ['account_id', filter.account],
      ['token_id', filter.token],
      ['automation_id', filter.automation],
      ['run', filter.run],
    ] as const) {
      if (value !== undefined) add(`${column} = ?`, value);
    }
    if (filter.kinds) add(`kind IN (${filter.kinds.map(() => '?').join(', ')})`, ...filter.kinds);
    if (filter.outcomes) add(`outcome IN (${filter.outcomes.map(() => '?').join(', ')})`, ...filter.outcomes);
    // Without the index on `at`: lines are wanted by id, and sorting all those of a year would take longer.
    if (filter.from !== undefined) add('until >= ?', filter.from);
    if (filter.to !== undefined) add('+at <= ?', filter.to);
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    // Not kept once prepared: there are too many ways to combine filters.
    const rows = this.#require().prepare(`SELECT * FROM lines ${where} ORDER BY id DESC LIMIT ?`).all(...values, filter.limit + 1) as Row[];
    return rows.map(toLine);
  }

  listSeries(device: string | undefined): SeriesRange[] {
    return [...this.#series.values()].flatMap(({ id, ...info }) => {
      if (device !== undefined && info.device !== device) return [];
      const range = this.#get<{ first: number | null; last: number | null }>(
        `SELECT min(first) AS first, max(last) AS last FROM (
           SELECT (SELECT min(at) FROM fine WHERE series = ?1) AS first, (SELECT max(at) FROM fine WHERE series = ?1) AS last
           UNION ALL
           SELECT (SELECT min(at) FROM coarse WHERE series = ?1), (SELECT max(at) FROM coarse WHERE series = ?1))`,
        id,
      );
      return range?.first == null || range.last == null ? [] : [{ ...info, firstAt: range.first, lastAt: range.last }];
    });
  }

  readPoints({ series, from, to: asked, count, now, waiting }: PointsQuery): PointsAnswer {
    // Nothing is known of what is to come.
    const to = Math.max(from, Math.min(asked, now));
    const id = this.#series.get(nameOf(series))?.id;
    const hasCoarse = id !== undefined && this.#get('SELECT 1 FROM coarse WHERE series = ? AND at >= ? AND at < ? LIMIT 1', id, floorTo(from, COARSE_MS), to) !== undefined;
    const stepMs = chooseStep(from, asked, count, !hasCoarse);
    const start = floorTo(from, stepMs);
    let carried = id === undefined ? null : (this.#lastBefore(id, start)?.last ?? null);
    for (const point of waiting) if (point.at < start) carried = point.last;
    const later = waiting.filter(({ at }) => at >= start && at < to);
    const buckets = resample(this.#listStretches(id, start, to, later), { from: start, to, stepMs, carried });
    return { stepMs, points: toReadPoints(buckets, stepMs, start, to) };
  }

  status(): FileStatus {
    let bytes = 0;
    for (const suffix of ['', '-wal']) bytes += statSync(this.#path + suffix, { throwIfNoEntry: false })?.size ?? 0;
    return { bytes, oldestLineAt: this.#oldestLineAt(), oldestPointAt: this.#oldestPointAt() };
  }

  /**
   * Removes what is too old, makes curves coarser, and removes the oldest when the file is too large. A clock that
   * jumps must not empty it: each call takes a day off the oldest end at most, unless `isWhole`, for a choice someone
   * has just made.
   */
  *tidy({ now, keepMs, isWhole }: { now: number; keepMs: number; isWhole: boolean }): Generator<void, void> {
    const oldest = Math.min(this.#oldestLineAt() ?? Infinity, this.#oldestPointAt() ?? Infinity);
    if (oldest === Infinity) return;
    const wanted = now - keepMs;
    yield* this.#removeBefore(isWhole ? wanted : Math.min(wanted, oldest + DAY));
    for (const { id } of [...this.#series.values()]) yield* this.#coarsen(id, now - FINE_KEPT_MS);
    while (this.#usedBytes() > this.#maxBytes) {
      const from = Math.min(this.#oldestLineAt() ?? Infinity, this.#oldestPointAt() ?? Infinity);
      if (from === Infinity || from >= now) break;
      yield* this.#removeBefore(from + EXCESS_MS);
    }
    // Free room is used again: giving it back each time would only wear the disk.
    if (isWhole || this.#freePages() > this.#pages() / 4) yield* this.#shrink();
  }

  *erase(erasure: Erasure): Generator<void, Erased> {
    if (erasure.what === 'everything') return this.#eraseEverything();
    const erased = { lines: 0, points: 0 };
    // What is removed on request is overwritten, not only forgotten.
    this.#require().exec('PRAGMA secure_delete = ON');
    try {
      if (erasure.what === 'before') yield* this.#removeBefore(erasure.before, erased, true);
      else {
        yield* this.#removeRows('DELETE FROM lines WHERE id IN (SELECT id FROM lines WHERE device_id = ? LIMIT ?)', [erasure.device], (rows) => (erased.lines += rows));
        erased.points += yield* this.forgetDevice(erasure.device);
      }
      yield* this.#shrink();
    } finally {
      this.#db?.exec('PRAGMA secure_delete = OFF');
    }
    // The former content of pages is in there too.
    this.#db?.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    return erased;
  }

  /** Its curves. What it did stays in the log. Returns how many points there were. */
  *forgetDevice(device: string): Generator<void, number> {
    let points = 0;
    for (const series of [...this.#series.values()]) {
      if (series.device !== device) continue;
      for (const { name } of TABLES) {
        const remove = `DELETE FROM ${name} WHERE series = ?1 AND at IN (SELECT at FROM ${name} WHERE series = ?1 LIMIT ?2)`;
        yield* this.#removeRows(remove, [series.id], (rows) => (points += rows));
      }
      this.#run('DELETE FROM series WHERE id = ?', series.id);
      this.#series.delete(nameOf(series));
    }
    return points;
  }

  // ---

  /** One at a time: a curve of a year has a hundred thousand points. */
  *#listStretches(id: number | undefined, from: number, to: number, waiting: Point[]): Generator<Stretch, void> {
    if (id !== undefined) {
      const select = ({ name, widthMs }: (typeof TABLES)[number]) => `SELECT at, lowest, highest, mean, last, ${widthMs} AS widthMs FROM ${name} WHERE series = ?1 AND at >= ?2 AND at < ?3`;
      yield* this.#statement(`${TABLES.map(select).join(' UNION ALL ')} ORDER BY at`).iterate(id, from, to) as unknown as Iterable<Stretch>;
    }
    for (const point of waiting) yield { ...point, widthMs: FINE_MS };
  }

  #writeCurve({ series, points, isInterrupted }: SeriesPoints): void {
    const id = this.#keepSeries(series);
    if (isInterrupted) this.#endCurve(id);
    // A bucket is there already when the clock went back.
    const insert = this.#statement(`
      INSERT INTO fine (series, at, lowest, highest, mean, last) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET lowest = min(lowest, excluded.lowest), highest = max(highest, excluded.highest),
        mean = (mean + excluded.mean) / 2, last = excluded.last`);
    for (const { at, lowest, highest, mean, last } of points) insert.run(id, at, lowest, highest, mean, last);
  }

  #keepSeries(info: SeriesInfo): number {
    const { device, source, key, name, kind, unit, min, max } = info;
    const known = this.#series.get(nameOf(info));
    if (known && known.name === name && known.kind === kind && known.unit === unit && known.min === min && known.max === max) return known.id;
    const { id } = this.#get<{ id: number }>(
      `INSERT INTO series (device, source, key, name, kind, unit, min, max) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET name = excluded.name, kind = excluded.kind, unit = excluded.unit, min = excluded.min, max = excluded.max
       RETURNING id`,
      device,
      source,
      key,
      name,
      kind,
      unit,
      min,
      max,
    )!;
    this.#series.set(nameOf(info), { ...info, id });
    return id;
  }

  /** Nobody knows what became of it after its last point, or after `at` when it is later. */
  #endCurve(id: number, at?: number): void {
    const last = this.#lastBefore(id, Infinity);
    if (!last || last.last === null) return;
    const end = at === undefined ? 0 : floorTo(at, FINE_MS);
    if (end > last.at) {
      this.#run('INSERT OR REPLACE INTO fine (series, at, lowest, highest, mean, last) VALUES (?1, ?2, ?3, ?3, ?3, NULL)', id, end, last.last);
    } else this.#run(`UPDATE ${last.table} SET last = NULL WHERE series = ? AND at = ?`, id, last.at);
  }

  /** The server says when it stops knowing a value. One that is still held was cut short: at the latest time in there. */
  #endAfterCrash(): Opened {
    const lastId = this.#get<{ id: number | null }>('SELECT max(id) AS id FROM lines')?.id ?? 0;
    const line = this.#get<{ until: number }>('SELECT until FROM lines ORDER BY id DESC LIMIT 1');
    const ends = [...this.#series.values()].map(({ id }) => this.#lastBefore(id, Infinity)?.at ?? 0);
    const newestAt = Math.max(line?.until ?? 0, ...ends);
    this.#transaction(() => {
      for (const { id } of this.#series.values()) this.#endCurve(id, newestAt);
    });
    const devices = [...new Set([...this.#series.values()].map(({ device }) => device))];
    return { lastId, newestAt: newestAt === 0 ? null : newestAt, devices };
  }

  #lastBefore(id: number, before: number): (Point & { table: Table }) | undefined {
    const until = before === Infinity ? Number.MAX_SAFE_INTEGER : before;
    let latest: (Point & { table: Table }) | undefined;
    for (const { name } of TABLES) {
      const row = this.#get<Point>(`SELECT at, lowest, highest, mean, last FROM ${name} WHERE series = ? AND at < ? ORDER BY at DESC LIMIT 1`, id, until);
      if (row && (!latest || row.at >= latest.at)) latest = { ...row, table: name };
    }
    return latest;
  }

  /** `isExact`: nothing older may stay, whatever has to be written for that. */
  *#removeBefore(before: number, erased: Erased = { lines: 0, points: 0 }, isExact = false): Generator<void, void> {
    yield* this.#removeRows('DELETE FROM lines WHERE id IN (SELECT id FROM lines WHERE at < ? LIMIT ?)', [before], (rows) => (erased.lines += rows));
    const limit = floorTo(before, COARSE_MS);
    for (const { id } of [...this.#series.values()]) {
      const carried = this.#lastBefore(id, limit);
      if (!carried) continue;
      if (carried.last !== null) {
        // A value that has not changed for that long is still a value: its last point moves along, once a day.
        if (!isExact && limit - carried.at < DAY && !this.#hasOthers(id, carried.at)) continue;
        this.#run('INSERT OR IGNORE INTO coarse (series, at, lowest, highest, mean, last) VALUES (?1, ?2, ?3, ?3, ?3, ?3)', id, limit, carried.last);
      }
      for (const { name } of TABLES) {
        const remove = `DELETE FROM ${name} WHERE series = ?1 AND at IN (SELECT at FROM ${name} WHERE series = ?1 AND at < ?2 LIMIT ?3)`;
        yield* this.#removeRows(remove, [id, limit], (rows) => (erased.points += rows));
      }
    }
  }

  /** Gives the room that is free back to the disk. */
  *#shrink(): Generator<void, void> {
    while (this.#freePages() > 0) {
      const before = this.#pages();
      // `exec`, since it only does its work while its rows are read.
      this.#require().exec(`PRAGMA incremental_vacuum(${STEP_ROWS})`);
      yield;
      if (this.#pages() === before) return;
    }
  }

  #hasOthers(id: number, at: number): boolean {
    return TABLES.some(({ name }) => this.#get(`SELECT 1 FROM ${name} WHERE series = ? AND at <> ? LIMIT 1`, id, at) !== undefined);
  }

  /** Turns what is older than that into larger buckets, a day at most, some hours at a time. */
  *#coarsen(id: number, before: number): Generator<void, void> {
    const oldest = this.#get<{ at: number | null }>('SELECT min(at) AS at FROM fine WHERE series = ?', id)?.at;
    if (oldest == null) return;
    const limit = floorTo(Math.min(before, oldest + DAY), COARSE_MS);
    for (let from = floorTo(oldest, COARSE_MS); from < limit; from += 4 * HOUR) {
      const to = Math.min(from + 4 * HOUR, limit);
      this.#transaction(() => {
        const rows = this.#statement('SELECT at, lowest, highest, mean, last FROM fine WHERE series = ? AND at >= ? AND at < ? ORDER BY at');
        const stretches = (rows.all(id, from, to) as unknown as Point[]).map((row) => ({ ...row, widthMs: FINE_MS }));
        const buckets = resample(stretches, { from, to, stepMs: COARSE_MS, carried: this.#lastBefore(id, from)?.last ?? null });
        const insert = this.#statement(`
          INSERT INTO coarse (series, at, lowest, highest, mean, last) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT DO UPDATE SET lowest = min(lowest, excluded.lowest), highest = max(highest, excluded.highest),
            mean = (mean + excluded.mean) / 2, last = excluded.last`);
        // The others only say what the one before says.
        for (const at of new Set(stretches.map((stretch) => floorTo(stretch.at, COARSE_MS)))) {
          const bucket = buckets.get(at)!;
          insert.run(id, at, bucket.lowest, bucket.highest, meanOf(bucket), bucket.last);
        }
        this.#run('DELETE FROM fine WHERE series = ? AND at >= ? AND at < ?', id, from, to);
      });
      yield;
    }
  }

  *#removeRows(sql: string, values: SQLInputValue[], onRemoved: (rows: number) => void): Generator<void, void> {
    let rows: number;
    do {
      rows = Number(this.#statement(sql).run(...values, STEP_ROWS).changes);
      onRemoved(rows);
      if (rows > 0) yield;
    } while (rows === STEP_ROWS);
  }

  /** Also the way out of a file that cannot be read any more. */
  #eraseEverything(): Erased {
    const erased = { lines: 0, points: 0 };
    try {
      const { lines, points } = this.#get<Erased>('SELECT (SELECT count(*) FROM lines) AS lines, (SELECT count(*) FROM fine) + (SELECT count(*) FROM coarse) AS points')!;
      Object.assign(erased, { lines, points });
    } catch {
      // Nobody can tell.
    }
    try {
      this.close();
    } catch {
      // It is about to go.
    }
    this.#db = undefined;
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(this.#path + suffix, { force: true });
    this.open();
    return erased;
  }

  #oldestLineAt(): number | null {
    return this.#get<{ at: number | null }>('SELECT min(at) AS at FROM lines')?.at ?? null;
  }

  #oldestPointAt(): number | null {
    let oldest = Infinity;
    for (const { id } of this.#series.values()) {
      for (const { name } of TABLES) {
        oldest = Math.min(oldest, this.#get<{ at: number | null }>(`SELECT min(at) AS at FROM ${name} WHERE series = ?`, id)?.at ?? Infinity);
      }
    }
    return oldest === Infinity ? null : oldest;
  }

  #pages(): number {
    return this.#get<{ page_count: number }>('PRAGMA page_count')!.page_count;
  }

  #freePages(): number {
    return this.#get<{ freelist_count: number }>('PRAGMA freelist_count')!.freelist_count;
  }

  #usedBytes(): number {
    const { page_size: size } = this.#get<{ page_size: number }>('PRAGMA page_size')!;
    return (this.#pages() - this.#freePages()) * size;
  }

  #readSeries(): void {
    const rows = this.#statement('SELECT id, device, source, key, name, kind, unit, min, max FROM series').all() as unknown as (SeriesInfo & { id: number })[];
    this.#series = new Map(rows.map((row) => [nameOf(row), { ...row }]));
  }

  #require(): DatabaseSync {
    if (!this.#db) throw new HistoryError('unavailable', 'The file is not open');
    return this.#db;
  }

  /** Prepared once. Every text comes from this file, never from what someone asks. */
  #statement(sql: string): StatementSync {
    let statement = this.#statements.get(sql);
    if (!statement) this.#statements.set(sql, (statement = this.#require().prepare(sql)));
    return statement;
  }

  #get<T>(sql: string, ...values: SQLInputValue[]): T | undefined {
    return this.#statement(sql).get(...values) as T | undefined;
  }

  #run(sql: string, ...values: SQLInputValue[]): void {
    this.#statement(sql).run(...values);
  }

  #transaction(work: () => void): void {
    const db = this.#require();
    db.exec('BEGIN IMMEDIATE');
    try {
      work();
      db.exec('COMMIT');
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
}

const nameOf = ({ device, source, key }: SeriesId): string => `${device} ${source} ${key}`;

const isJson = (field: keyof LogLine) => field === 'first' || field === 'last' || field === 'requested';

function toColumn(field: keyof LogLine, value: CapabilityValue): SQLInputValue {
  if (value === null) return null;
  if (isJson(field)) return JSON.stringify(value);
  return typeof value === 'boolean' ? Number(value) : value;
}

function toLine(row: Row): LogLine {
  const line: Record<string, unknown> = {};
  for (const field of FIELDS) {
    const value = row[COLUMNS[field]]!;
    line[field] = value !== null && isJson(field) ? JSON.parse(value as string) : value;
  }
  if (line.patternLoop !== null) line.patternLoop = line.patternLoop === 1;
  return line as unknown as LogLine;
}

/** What an error of SQLite or of the system says of the file. */
export function problemOf(error: unknown): HistoryProblem {
  if (error instanceof HistoryError) return error.problem;
  const { errcode, code } = error as { errcode?: number; code?: string };
  switch ((errcode ?? 0) & 0xff) {
    // CORRUPT, NOTADB; ERROR stands for a file whose tables are not ours.
    case 11:
    case 26:
    case 1:
      return 'damaged';
    case 13:
      return 'disk_full';
    // PERM, READONLY, IOERR, CANTOPEN
    case 3:
    case 8:
    case 10:
    case 14:
      return 'not_writable';
    default:
      return code === 'ENOSPC' ? 'disk_full' : code === 'EPERM' || code === 'EACCES' || code === 'EBUSY' || code === 'EROFS' ? 'not_writable' : 'unavailable';
  }
}
