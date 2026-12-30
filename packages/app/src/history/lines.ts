import type { LogLine, Scalar, TopicState } from '@nexumplus/core/api-types';

/** What the topic leaves out is null. */
const EMPTY: Omit<LogLine, 'id' | 'at' | 'until' | 'kind'> = {
  growing: false,
  deviceId: null,
  deviceName: null,
  capability: null,
  capabilityName: null,
  unit: null,
  first: null,
  last: null,
  lowest: null,
  highest: null,
  count: 0,
  durationMs: null,
  limitedCount: 0,
  limitedBy: null,
  requested: null,
  failedCount: 0,
  patternPoints: null,
  patternLoop: null,
  patternWith: null,
  by: null,
  accountId: null,
  accountName: null,
  tokenId: null,
  tokenName: null,
  byAutomationId: null,
  byAutomationName: null,
  trigger: null,
  automationId: null,
  automationName: null,
  run: null,
  outcome: null,
  code: null,
};

/** The last lines, by id. One that did not change since `before` is the same object, so that its row is left alone. */
export function readLines(state: TopicState | undefined, before: ReadonlyMap<number, LogLine> = new Map()): Map<number, LogLine> {
  const found = new Map<number, Record<string, Scalar>>();
  for (const [key, value] of Object.entries(state ?? {})) {
    const [root, id, field] = key.split('.');
    if (root !== 'line' || field === undefined) continue;
    let fields = found.get(Number(id));
    if (!fields) found.set(Number(id), (fields = {}));
    fields[field] = value;
  }
  const lines = new Map<number, LogLine>();
  for (const [id, fields] of found) {
    if (typeof fields.at !== 'string' || typeof fields.kind !== 'string') continue;
    const line = { id, until: fields.at, ...EMPTY, ...fields } as LogLine;
    const known = before.get(id);
    lines.set(id, known && isSame(known, line) ? known : line);
  }
  return lines;
}

export const isSame = (a: LogLine, b: LogLine): boolean => (Object.keys(b) as (keyof LogLine)[]).every((field) => a[field] === b[field]);

export interface LogDay {
  key: string;
  /** Of its latest line. */
  at: string;
  lines: LogLine[];
}

/** Gathers lines, from the latest, by the day where the browser is. A clock that was set may bring a day back. */
export function byDay(lines: readonly LogLine[]): LogDay[] {
  const days: LogDay[] = [];
  const seen = new Map<string, number>();
  let last: string | undefined;
  for (const line of lines) {
    const day = new Date(line.at).toDateString();
    if (day !== last) {
      const times = seen.get(day) ?? 0;
      seen.set(day, times + 1);
      days.push({ key: `${day} ${times}`, at: line.at, lines: [] });
      last = day;
    }
    days.at(-1)!.lines.push(line);
  }
  return days;
}

export interface Run {
  id: string;
  /** Not there when it was not recorded, or is older than what was read. */
  started: LogLine | undefined;
  ended: LogLine | undefined;
}

/** The runs of an automation, from the latest line of each. */
export function toRuns(lines: readonly LogLine[]): Run[] {
  const runs = new Map<string, Run>();
  for (const line of lines) {
    if (line.run === null) continue;
    const run = runs.get(line.run) ?? { id: line.run, started: undefined, ended: undefined };
    if (line.kind === 'automation_started') run.started = line;
    if (line.kind === 'automation_ended') run.ended = line;
    runs.set(line.run, run);
  }
  return [...runs.values()];
}
