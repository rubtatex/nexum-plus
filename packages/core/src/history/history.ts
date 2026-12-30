import type { FastifyBaseLogger } from 'fastify';
import { ApiError } from '../api/errors.ts';
import type { Automations } from '../automations/automations.ts';
import type { Commands } from '../devices/commands.ts';
import type { ReadingSource } from '../devices/device.ts';
import { deviceTopic, type DeviceRegistry } from '../devices/registry.ts';
import type { IntegrationManager } from '../integrations/manager.ts';
import type { StateStore, TopicWriter } from '../state/state-store.ts';
import type { Storage } from '../storage/storage.ts';
import { Clock, type Jump } from './clock.ts';
import { CurveRecorder } from './curve-recorder.ts';
import { FileThread } from './file-thread.ts';
import { LINE_FIELDS, LogRecorder } from './log-recorder.ts';
import {
  DAY,
  HistoryError,
  HOUR,
  MINUTE,
  SECOND,
  type Erased,
  type Erasure,
  type FileStatus,
  type HistoryProblem,
  type LineFilter,
  type LogLine,
  type PointsAnswer,
  type SeriesId,
  type SeriesInfo,
  type SeriesRange,
} from './model.ts';

export const LOG_TOPIC = 'log';
const LOG_INTERVAL_MS = 250;
/** Lines the topic holds. Older ones are read with the API. */
export const LIVE_LINES = 30;

export const KEPT_DAYS = [1, 7, 14, 30, 90, 180, 365] as const;
export type KeptDays = (typeof KEPT_DAYS)[number];
const SETTINGS = 'history';
const DEFAULT_SETTINGS: HistorySettings = { recording: true, days: 30 };
const MAX_FILE_BYTES = 200 * 1024 * 1024;

const TICK_MS = SECOND;
const LINES_EVERY_MS = 10 * SECOND;
const LINES_AT_ONCE = 500;
/** Each curve has its own place in the file: a write touches as many pages as there are curves, however few points. */
const CURVES_EVERY_MS = 5 * MINUTE;
const POINTS_AT_ONCE = 5_000;
/** After a write that failed. */
const RETRY_MS = MINUTE;
const TIDY_EVERY_MS = HOUR;
const CLOSE_TIMEOUT_MS = 1_000;

export interface HistorySettings {
  recording: boolean;
  days: KeptDays;
}

export interface HistoryStatus extends HistorySettings, Omit<FileStatus, 'bytes'> {
  /** What keeps it from being recorded. */
  problem: HistoryProblem | null;
  /** Null when nobody can tell. */
  bytes: number | null;
  maxBytes: number;
}

export interface LogPage {
  lines: { line: LogLine; isGrowing: boolean }[];
  /** To give as `before` for the next page. */
  next: number | null;
}

export interface HistoryOptions {
  /** Its file, which is made when missing. Nothing is recorded without one. */
  path: string;
  maxBytes?: number;
}

/** The log and the curves: what is told to the server, what goes to the file, and what is read. */
export class History {
  readonly #storage: Storage;
  readonly #devices: DeviceRegistry;
  readonly #state: StateStore;
  readonly #log: FastifyBaseLogger;
  readonly #maxBytes: number;
  readonly #file: FileThread | undefined;
  readonly #clock = new Clock((jump) => this.#onJump(jump));
  readonly #lines: LogRecorder;
  readonly #curves: CurveRecorder;
  #settings: HistorySettings;
  #problem: HistoryProblem | null = null;
  #opening: Promise<void> | undefined;
  #isOpen = false;
  #isClosed = false;
  /** While the server is not sure to stay on this version: another one must find the file as it left it. */
  #isHeld = false;
  #tick: NodeJS.Timeout | undefined;
  #tidying: NodeJS.Timeout | undefined;
  #linesWrittenAt = 0;
  #curvesWrittenAt = 0;
  #retryAt = -Infinity;
  /** One at a time. */
  #writing: Promise<void> | undefined;
  #writer: TopicWriter | undefined;
  readonly #shown = new Set<number>();
  /** Devices with curves in the file. */
  readonly #drawn = new Set<string>();
  /** Changes when lines went away. */
  #revision = 0;

  constructor({ storage, devices, commands, automations, integrations, state, log, file }: {
    storage: Storage;
    devices: DeviceRegistry;
    commands: Commands;
    automations: Automations;
    integrations: IntegrationManager;
    state: StateStore;
    log: FastifyBaseLogger;
    file: HistoryOptions | undefined;
  }) {
    this.#storage = storage;
    this.#devices = devices;
    this.#state = state;
    this.#log = log;
    this.#maxBytes = file?.maxBytes ?? MAX_FILE_BYTES;
    this.#file = file && new FileThread({ path: file.path, maxBytes: this.#maxBytes }, (error) => this.#onThreadEnd(error));
    if (!file) this.#problem = 'unavailable';
    this.#settings = readSettings(storage);
    this.#lines = new LogRecorder({
      clock: this.#clock,
      devices,
      nameOfAutomation: (id) => automations.nameOf(id),
      onWaiting: () => this.#wake(),
      onLine: (line) => this.#show(line),
    });
    this.#curves = new CurveRecorder(this.#clock, () => this.#wake());
    commands.observe({
      onAccepted: (...given) => this.#isRecording && this.#lines.onAccepted(...given),
      onFailed: (...given) => this.#isRecording && this.#lines.onFailed(...given),
      onRefused: (...given) => this.#isRecording && this.#lines.onRefused(...given),
    });
    automations.observe((event) => {
      if (this.#isRecording) this.#lines.onAutomation(event);
    });
    devices.onReading((device, source, key, value) => {
      if (this.#isRecording) this.#curves.note(device, source, key, value);
    });
    devices.onChange(() => this.#forgetRemovedDevices());
    // One of a disabled integration is only in storage.
    integrations.onChange(() => this.#forgetRemovedDevices());
    state.define({
      name: LOG_TOPIC,
      permission: 'history.view',
      intervalMs: LOG_INTERVAL_MS,
      start: (writer) => {
        this.#writer = writer;
        this.#shown.clear();
        this.#showStatus();
        if (this.#isOpen) for (const line of this.#lines.recent) this.#show(line);
        return () => {
          this.#writer = undefined;
        };
      },
    });
  }

  /** With `isHeld`, the file is neither read nor written before `release`: what happens meanwhile waits in memory. */
  start({ isHeld = false } = {}): void {
    this.#isHeld = isHeld;
    if (!this.#file) return;
    if (this.#settings.recording) this.#noteAll();
    void this.#open();
    this.#tidying = setInterval(() => void this.#tidy(false), TIDY_EVERY_MS).unref();
  }

  release(): void {
    if (!this.#isHeld) return;
    this.#isHeld = false;
    if (this.#file) void this.#open();
  }

  /** Writes what is left. The devices must be gone already. */
  async close(): Promise<void> {
    if (this.#isClosed) return;
    clearInterval(this.#tidying);
    if (this.#file) {
      const write = async () => {
        if (!this.#isRecording) return;
        this.#lines.settle(true);
        this.#curves.endAll();
        await this.#opening;
        await this.#write({ isEnd: true });
      };
      await withinTime(write(), CLOSE_TIMEOUT_MS);
      this.#isClosed = true;
      await this.#file.end(CLOSE_TIMEOUT_MS);
    }
    this.#isClosed = true;
    clearInterval(this.#tick);
  }

  // --- For clients

  async readLines(filter: LineFilter): Promise<LogPage> {
    await this.#requireOpen();
    // Before the question: what is written meanwhile is then found twice rather than never.
    const { limit, before } = filter;
    const unwritten = new Set(this.#lines.listUnwritten({ limit, before }).map(({ id }) => id));
    const fresh = this.#lines.listUnwritten(filter);
    const stored = await this.#ask(this.#file!.ask('readLines', filter));
    // The last one only tells that there are more.
    const floor = stored.length > limit ? stored[limit]!.id : 0;
    const lines = [...fresh, ...stored.filter(({ id }) => !unwritten.has(id))].filter(({ id }) => id > floor).sort((a, b) => b.id - a.id);
    const page = lines.slice(0, limit);
    const next = lines.length > limit ? page.at(-1)!.id : floor > 0 ? floor + 1 : null;
    return { lines: page.map((line) => ({ line, isGrowing: this.#lines.isGrowing(line) })), next };
  }

  async listSeries(device: string): Promise<SeriesRange[]> {
    await this.#requireOpen();
    const fresh = this.#curves.listSeries(device);
    const stored = await this.#ask(this.#file!.ask('listSeries', { device }));
    const all = new Map(stored.map((series) => [`${series.source} ${series.key}`, series]));
    for (const series of fresh) {
      const known = all.get(`${series.source} ${series.key}`);
      const firstAt = Math.min(known?.firstAt ?? Infinity, series.firstAt);
      all.set(`${series.source} ${series.key}`, { ...series, firstAt, lastAt: Math.max(known?.lastAt ?? 0, series.lastAt) });
    }
    return [...all.values()].sort((a, b) => (a.source === b.source ? (a.key < b.key ? -1 : 1) : a.source < b.source ? -1 : 1));
  }

  async readPoints(series: SeriesId, range: { from: number; to: number; count: number }): Promise<PointsAnswer & { series: SeriesInfo }> {
    const info = (await this.listSeries(series.device)).find(({ source, key }) => source === series.source && key === series.key);
    if (!info) throw new ApiError(404, 'unknown_series', 'Nothing was recorded under this name');
    const waiting = this.#curves.listUnwritten(series);
    const answer = await this.#ask(this.#file!.ask('readPoints', { series, ...range, now: this.#clock.now(), waiting }));
    return { series: info, ...answer };
  }

  /** The present time, as what is recorded is dated. */
  now(): number {
    return this.#clock.now();
  }

  async readStatus(): Promise<HistoryStatus> {
    await this.#opening;
    let status: { bytes: number | null } & Omit<FileStatus, 'bytes'> = { bytes: null, oldestLineAt: null, oldestPointAt: null };
    if (this.#isOpen) {
      // Whoever wants to know what is wrong must get an answer.
      status = await this.#file!.ask('status', {}).catch((error: unknown) => {
        this.#noteProblem(error);
        return status;
      });
    }
    return { ...this.#settings, problem: this.#problem, ...status, maxBytes: this.#maxBytes };
  }

  async update({ recording = this.#settings.recording, days = this.#settings.days }: { recording?: boolean | undefined; days?: KeptDays | undefined }): Promise<HistoryStatus> {
    const former = this.#settings;
    const isStopping = former.recording && !recording;
    if (isStopping) {
      this.#lines.settle(true);
      this.#curves.endAll();
    }
    this.#storage.settings.set(SETTINGS, { recording, days });
    this.#settings = { recording, days };
    if (isStopping) await this.#write({ isEnd: true });
    if (!former.recording && recording) this.#noteAll();
    if (days < former.days) void this.#tidy(true);
    this.#showStatus();
    return this.readStatus();
  }

  async erase(erasure: Erasure): Promise<Erased> {
    if (!this.#file) throw unavailable('Nothing is recorded on this server');
    if (this.#isHeld) throw unavailable();
    await this.#opening;
    if (erasure.what !== 'everything' && !this.#isOpen) throw unavailable();
    // So that what is still in memory is counted, and nothing on its way arrives after.
    if (this.#isOpen) {
      this.#lines.settle(true);
      await this.#write({ isEnd: true });
    }
    const isForgotten =
      erasure.what === 'everything' ? () => true : erasure.what === 'before' ? ({ at }: LogLine) => at < erasure.before : ({ deviceId }: LogLine) => deviceId === erasure.device;
    this.#lines.forget(isForgotten);
    // Some may have changed without a word while nothing was recorded.
    if (erasure.what === 'everything') this.#curves.endAll();
    this.#curves.forget(erasure.what === 'before' ? erasure.before : Infinity, erasure.what === 'device' ? erasure.device : undefined);
    try {
      const erased = await this.#ask(this.#file.ask('erase', erasure));
      if (erasure.what === 'everything') {
        // It is a new file, whatever became of the former one.
        this.#isOpen = true;
        this.#setProblem(null);
        if (this.#isRecording) this.#noteAll();
      }
      return erased;
    } finally {
      this.#revision += 1;
      for (const id of [...this.#shown]) if (!this.#lines.recent.some((line) => line.id === id)) this.#hide(id);
      this.#showStatus();
      this.#wake();
    }
  }

  // --- The file

  /** False when it was turned off, or when what is wrong will not mend by itself. */
  get #isRecording(): boolean {
    const isLost = this.#problem === 'damaged' || this.#problem === 'newer_version' || !this.#file;
    return this.#settings.recording && !isLost && !this.#isClosed;
  }

  #open(): Promise<void> {
    if (this.#isHeld) return Promise.resolve();
    return (this.#opening ??= (async () => {
      try {
        const { lastId, newestAt, devices } = await this.#file!.ask('open', {});
        this.#lines.continueFrom(lastId);
        if (newestAt !== null) this.#clock.noteReached(newestAt);
        this.#isOpen = true;
        this.#setProblem(null);
        for (const line of this.#lines.recent) this.#show(line);
        for (const id of devices) this.#drawn.add(id);
        this.#forgetRemovedDevices();
        void this.#tidy(false);
      } catch (error) {
        this.#noteProblem(error);
      } finally {
        this.#opening = undefined;
      }
    })());
  }

  async #requireOpen(): Promise<void> {
    if (this.#file && !this.#isOpen && performance.now() >= this.#retryAt) await this.#open();
    if (!this.#isOpen) throw unavailable();
  }

  async #ask<T>(answer: Promise<T>): Promise<T> {
    try {
      return await answer;
    } catch (error) {
      this.#noteProblem(error);
      throw unavailable();
    }
  }

  #noteProblem(error: unknown): void {
    if (this.#isClosed) return;
    this.#retryAt = performance.now() + RETRY_MS;
    const problem = error instanceof HistoryError ? error.problem : 'unavailable';
    if (problem !== this.#problem) this.#log.error({ err: error, problem }, 'the log and the history are not recorded');
    this.#setProblem(problem);
    this.#wake();
  }

  #setProblem(problem: HistoryProblem | null): void {
    if (problem === this.#problem) return;
    if (problem === null) this.#log.info('the log and the history are recorded again');
    this.#problem = problem;
    if (problem === null && this.#settings.recording) this.#noteAll();
    this.#showStatus();
  }

  #onThreadEnd(error: Error | undefined): void {
    this.#isOpen = false;
    this.#noteProblem(new HistoryError('unavailable', error?.message ?? 'The thread of the history ended'));
  }

  /** Only turns while something waits. */
  #wake(): void {
    if (this.#isClosed || !this.#file || this.#tick) return;
    const now = performance.now();
    // What comes after a quiet time waits for what follows it.
    this.#linesWrittenAt = now;
    this.#curvesWrittenAt = now;
    this.#tick = setInterval(() => this.#onTick(), TICK_MS).unref();
  }

  #onTick(): void {
    this.#clock.now();
    this.#lines.settle();
    const now = performance.now();
    if (now < this.#retryAt || this.#isHeld) return;
    if (!this.#isOpen) {
      if (this.#isRecording && !this.#opening) void this.#open();
      else if (!this.#isRecording) this.#rest();
      return;
    }
    if (!this.#isRecording) {
      this.#rest();
      return;
    }
    if (this.#writing || this.#clock.isDoubtful) return;
    const areLinesDue = this.#lines.waiting > 0 && (now - this.#linesWrittenAt >= LINES_EVERY_MS || this.#lines.waiting >= LINES_AT_ONCE);
    const areCurvesDue = this.#curves.hasActive && (now - this.#curvesWrittenAt >= CURVES_EVERY_MS || this.#curves.waiting >= POINTS_AT_ONCE);
    if (areLinesDue || areCurvesDue) void this.#write({ hasCurves: areCurvesDue });
    else if (!this.#lines.hasOpen && this.#lines.waiting === 0 && !this.#curves.hasActive && this.#problem === null) this.#rest();
  }

  #rest(): void {
    clearInterval(this.#tick);
    this.#tick = undefined;
  }

  /** `isEnd`: with what is not over yet. */
  async #write({ isEnd = false, hasCurves = isEnd }: { isEnd?: boolean; hasCurves?: boolean }): Promise<void> {
    await this.#writing;
    if (!this.#isOpen) return;
    const lines = this.#lines.takeWaiting();
    const curves = hasCurves ? this.#curves.takeWaiting(isEnd) : [];
    const now = performance.now();
    this.#linesWrittenAt = now;
    if (hasCurves) this.#curvesWrittenAt = now;
    if (lines.length === 0 && curves.length === 0) return;
    const write = async () => {
      let isWritten = false;
      try {
        await this.#file!.ask('write', { lines, curves });
        isWritten = true;
        this.#setProblem(null);
      } catch (error) {
        this.#noteProblem(error);
      } finally {
        this.#lines.finish(isWritten);
        if (hasCurves) this.#curves.finish(isWritten);
        this.#writing = undefined;
      }
    };
    await (this.#writing = write());
  }

  async #tidy(isWhole: boolean): Promise<void> {
    if (!this.#isOpen || this.#clock.isDoubtful) return;
    try {
      await this.#file!.ask('tidy', { now: this.#clock.now(), keepMs: this.#settings.days * DAY, isWhole });
    } catch (error) {
      this.#noteProblem(error);
    }
  }

  // --- What happens

  /** Everything that is known at the moment. */
  #noteAll(): void {
    for (const device of this.#devices.list()) {
      if (!device.available) continue;
      const values = this.#state.read(deviceTopic(device.id)) ?? {};
      const note = (source: ReadingSource, { key }: { key: string }) => this.#curves.note(device, source, key, values[`${source}.${key}`] ?? null);
      if (device.isMeasured) for (const attribute of device.descriptor.attributes) note('attribute', attribute);
      for (const capability of device.descriptor.capabilities) note('capability', capability);
    }
  }

  #forgetRemovedDevices(): void {
    for (const id of new Set([...this.#drawn, ...this.#curves.listDevices()])) {
      if (this.#storage.devices.get(id)) continue;
      this.#curves.drop(id);
      this.#drawn.delete(id);
      // Otherwise at the next start.
      if (this.#isOpen) this.#file!.ask('forgetDevice', { device: id }).catch((error: unknown) => this.#noteProblem(error));
    }
  }

  #onJump(jump: Jump): void {
    const { byMs, isCorrection } = jump;
    this.#log.info({ byMs, isCorrection }, 'the clock was set');
    if (isCorrection) this.#lines.shift(byMs);
    this.#curves.jump(jump, Date.now());
  }

  // --- The topic

  #showStatus(): void {
    this.#writer?.update({ recording: this.#settings.recording, problem: this.#problem, revision: this.#revision });
  }

  #show(line: LogLine): void {
    // Its id is not settled before.
    if (!this.#writer || !this.#isOpen) return;
    const { id, at, until, ...fields } = line;
    if (!this.#shown.has(id)) {
      // One that ended long ago has no reason to come back.
      if (this.#shown.size >= LIVE_LINES && id < Math.min(...this.#shown)) return;
      this.#shown.add(id);
      if (this.#shown.size > LIVE_LINES) this.#hide(Math.min(...this.#shown));
    }
    for (const [field, value] of Object.entries(fields)) if (value !== null) this.#writer.set(`line.${id}.${field}`, value);
    for (const [field, time] of [['at', at], ['until', until]] as const) this.#writer.set(`line.${id}.${field}`, new Date(time).toISOString());
    this.#writer.set(`line.${id}.growing`, this.#lines.isGrowing(line));
  }

  #hide(id: number): void {
    this.#shown.delete(id);
    for (const field of LINE_FIELDS) this.#writer?.delete(`line.${id}.${field}`);
  }
}

function readSettings(storage: Storage): HistorySettings {
  const stored = storage.settings.get(SETTINGS) as Partial<HistorySettings> | undefined;
  return { ...DEFAULT_SETTINGS, ...stored };
}

const unavailable = (message = 'The file of the history cannot be read at the moment: see GET /history/settings') =>
  new ApiError(503, 'history_unavailable', message);

async function withinTime(work: Promise<void>, timeoutMs: number): Promise<void> {
  await Promise.race([work, new Promise<void>((resolve) => setTimeout(resolve, timeoutMs).unref())]);
}
