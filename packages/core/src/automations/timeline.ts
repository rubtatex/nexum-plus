import { AUTOMATION_LIMITS } from '../api/limits.ts';
import type { TopicWriter } from '../state/state-store.ts';
import type { Scalar } from '../state/topic-state.ts';

/** Of the log, in the live topic: the rest is read once. */
const LIVE_LINES = 20;

/** What is told of an action, in progress or to come. Absent when it means nothing for it. */
export interface Shown {
  kind: string;
  /** A JSON pointer into the content. Absent for a script. */
  path?: string | undefined;
  note?: string | undefined;
  target?: string | undefined;
  value?: Scalar | undefined;
  /** What the device gets of it, once limited: foreseen for an action to come. */
  applied?: Scalar | undefined;
  durationMs?: number | undefined;
  startedAt?: string | undefined;
  /** Its value or its duration was drawn. */
  drawn?: boolean | undefined;
  /** It writes nothing: the capability was taken, or the device could not and the action is optional. */
  skipped?: boolean | undefined;
  /** Of the innermost repetition, from 1. `passes` is absent when nobody knows. */
  pass?: number | undefined;
  passes?: number | undefined;
}
const FIELDS = ['kind', 'path', 'note', 'target', 'value', 'applied', 'durationMs', 'startedAt', 'drawn', 'skipped', 'pass', 'passes'] as const;

export interface LogLine {
  /** From 1, for each automation since the server started. */
  number: number;
  at: string;
  level: 'info' | 'warning' | 'error';
  /** `script` for what a script writes. */
  code: string;
  text: string;
  target: string | null;
}

/** What an automation shows of itself: one topic, whose keys only say what changes. */
export class Timeline {
  readonly #topic: TopicWriter;
  readonly #lanes = new Set<number>();
  readonly #keys = new Set<string>();
  #lines: LogLine[] = [];
  #count = 0;

  constructor(topic: TopicWriter) {
    this.#topic = topic;
    topic.update({ running: false, run: null, startedAt: null, startedBy: null, startedByName: null, result: null, endedAt: null, errorCode: null, errorMessage: null, errorPlace: null });
  }

  get lines(): readonly LogLine[] {
    return this.#lines;
  }

  /** `by`: `user`, `trigger` or `automation`, with the name of who, or the place of the trigger. */
  begin(run: string, by: string, name: string): void {
    this.#clear();
    const startedAt = new Date().toISOString();
    this.#topic.update({ running: true, run, startedAt, startedBy: by, startedByName: name, result: null, endedAt: null, errorCode: null, errorMessage: null, errorPlace: null });
  }

  /** `place`: a JSON pointer into the content, or `line 12` of the text for a script. */
  end(result: string, error?: { code: string; message: string; place: string | null }): void {
    for (const lane of [...this.#lanes]) this.closeLane(lane);
    this.#delete('drawn');
    this.#topic.update({ running: false, result, endedAt: new Date().toISOString(), errorCode: error?.code ?? null, errorMessage: error?.message ?? null, errorPlace: error?.place ?? null });
  }

  /** Branches that run at once have the lowest numbers that are free. The first is 1. */
  openLane(): number {
    let lane = 1;
    while (this.#lanes.has(lane)) lane += 1;
    this.#lanes.add(lane);
    return lane;
  }

  closeLane(lane: number): void {
    this.show(lane, 'now', undefined);
    this.show(lane, 'next', undefined);
    this.#lanes.delete(lane);
  }

  show(lane: number, when: 'now' | 'next', shown: Shown | undefined): void {
    for (const field of FIELDS) {
      const key = `lane.${lane}.${when}.${field}`;
      const value = shown?.[field];
      if (value === undefined) this.#delete(key);
      else this.#set(key, value);
    }
  }

  drew(values: readonly number[]): void {
    if (values.length > 0) this.#set('drawn', values.join(' '));
  }

  /** `taken`: this automation no longer writes to it. `took`: another one no longer does. */
  mark(what: 'taken' | 'took', target: string, by: { kind: string; name: string } | undefined): void {
    for (const field of ['kind', 'name'] as const) {
      const key = `${what}.${target}.${field}`;
      if (by) this.#set(key, by[field]);
      else this.#delete(key);
    }
  }

  log(level: LogLine['level'], code: string, text: string, target: string | null = null): void {
    this.#count += 1;
    const line: LogLine = { number: this.#count, at: new Date().toISOString(), level, code, text: text.slice(0, 500), target };
    this.#lines = [...this.#lines, line].slice(-AUTOMATION_LIMITS.logLines);
    for (const field of ['at', 'level', 'code', 'text', 'target'] as const) {
      this.#topic.set(`log.${this.#count}.${field}`, line[field]);
      this.#topic.delete(`log.${this.#count - LIVE_LINES}.${field}`);
    }
  }

  #set(key: string, value: Scalar): void {
    this.#keys.add(key);
    this.#topic.set(key, value);
  }

  #delete(key: string): void {
    if (this.#keys.delete(key)) this.#topic.delete(key);
  }

  #clear(): void {
    for (const key of [...this.#keys]) this.#delete(key);
    this.#lanes.clear();
  }
}
