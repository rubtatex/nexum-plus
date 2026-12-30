import type { CapabilityValue } from '@nexumplus/sdk';
import type { CeilingSource } from '../access/refusals.ts';
import type { RunResult } from '../automations/run.ts';
import type { ReadingSource } from '../devices/device.ts';

/** What the server and the thread that owns the file both speak of. Times are milliseconds since the epoch. */

export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Curves are kept in buckets of the first size, then of the second once they are older than `FINE_KEPT_MS`. */
export const FINE_MS = 10 * SECOND;
export const COARSE_MS = 5 * MINUTE;
export const FINE_KEPT_MS = 48 * HOUR;

export const LINE_KINDS = [
  'command',
  'pattern',
  'pattern_end',
  'automation_started',
  'automation_ended',
  'automation_taken',
  'automation_given_back',
  'not_kept',
] as const;
export type LineKind = (typeof LINE_KINDS)[number];

/** Of a command, then of the end of an automation. */
export const LINE_OUTCOMES = [
  'accepted',
  'limited',
  'failed',
  'refused',
  'completed',
  'stopped',
  'restarted',
  'general_stop',
  'server_stopping',
] as const satisfies readonly (RunResult | 'accepted' | 'limited' | 'refused')[];
export type LineOutcome = (typeof LINE_OUTCOMES)[number];

export const LINE_AUTHORS = ['account', 'token', 'automation', 'trigger'] as const;
export type LineAuthor = (typeof LINE_AUTHORS)[number];

/** One line of the log. Names are as they were. What means nothing for its kind is null. */
export interface LogLine {
  /** In the order things began, whatever the clock said. */
  id: number;
  at: number;
  /** Of the last thing it gathers. */
  until: number;
  kind: LineKind;
  deviceId: string | null;
  deviceName: string | null;
  capability: string | null;
  capabilityName: string | null;
  unit: string | null;
  /** As applied, once limited; as asked when refused. */
  first: CapabilityValue;
  last: CapabilityValue;
  lowest: number | null;
  highest: number | null;
  /** How many commands it gathers. */
  count: number;
  /** Of the last one. */
  durationMs: number | null;
  limitedCount: number;
  /** Whose ceiling lowered the last one that was, and what it asked for. */
  limitedBy: CeilingSource | null;
  requested: CapabilityValue;
  /** Accepted, but they did not reach the device or it refused them. */
  failedCount: number;
  patternPoints: number | null;
  patternLoop: boolean | null;
  /** Keys separated by spaces. */
  patternWith: string | null;
  by: LineAuthor | null;
  /** The account behind it: of the token too, and the one an automation acts for. */
  accountId: string | null;
  accountName: string | null;
  tokenId: string | null;
  tokenName: string | null;
  /** The automation that did it. */
  byAutomationId: string | null;
  byAutomationName: string | null;
  /** The place of the trigger in the automation: `/triggers/0`. */
  trigger: string | null;
  /** The automation it is about, or whose command it is. */
  automationId: string | null;
  automationName: string | null;
  run: string | null;
  outcome: LineOutcome | null;
  /** The code of the error, or why an automation was stopped. */
  code: string | null;
}

export interface LineFilter {
  /** Only those with a smaller id. */
  before?: number | undefined;
  limit: number;
  device?: string | undefined;
  capability?: string | undefined;
  account?: string | undefined;
  token?: string | undefined;
  automation?: string | undefined;
  run?: string | undefined;
  kinds?: readonly LineKind[] | undefined;
  outcomes?: readonly LineOutcome[] | undefined;
  /** Those that were going on in that time. */
  from?: number | undefined;
  to?: number | undefined;
}

export interface SeriesId {
  device: string;
  source: ReadingSource;
  key: string;
}

/** One curve, as its device last described it. */
export interface SeriesInfo extends SeriesId {
  name: string;
  /** `number` for an attribute, the kind of the capability otherwise. A toggle is 0 or 1. */
  kind: string;
  unit: string | null;
  min: number | null;
  max: number | null;
}

/** What a value was during a bucket, which starts at `at`. The mean counts how long each value lasted. */
export interface Point {
  at: number;
  lowest: number;
  highest: number;
  mean: number;
  /** At its end, and until the next one. Null: nobody knew any more. */
  last: number | null;
}

/** Same, or nothing known at all. */
export interface ReadPoint {
  at: number;
  lowest: number | null;
  highest: number | null;
  mean: number | null;
  last: number | null;
}

export interface SeriesPoints {
  series: SeriesInfo;
  points: Point[];
  /** Points before these were lost: the curve stops there. */
  isInterrupted: boolean;
}

export interface Batch {
  lines: LogLine[];
  curves: SeriesPoints[];
}

export interface SeriesRange extends SeriesInfo {
  firstAt: number;
  lastAt: number;
}

export interface PointsQuery {
  series: SeriesId;
  from: number;
  to: number;
  /** At most. */
  count: number;
  now: number;
  /** What is not in the file yet. */
  waiting: Point[];
}

export interface PointsAnswer {
  stepMs: number;
  points: ReadPoint[];
}

export type Erasure = { what: 'everything' } | { what: 'before'; before: number } | { what: 'device'; device: string };

export interface Erased {
  lines: number;
  points: number;
}

export interface FileStatus {
  bytes: number;
  oldestLineAt: number | null;
  oldestPointAt: number | null;
}

/** What is found when the file is opened. */
export interface Opened {
  lastId: number;
  /** The latest time it speaks of. */
  newestAt: number | null;
  /** Those that have curves. */
  devices: string[];
}

export const HISTORY_PROBLEMS = ['damaged', 'disk_full', 'not_writable', 'newer_version', 'unavailable'] as const;
export type HistoryProblem = (typeof HISTORY_PROBLEMS)[number];

export class HistoryError extends Error {
  readonly problem: HistoryProblem;

  constructor(problem: HistoryProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}
