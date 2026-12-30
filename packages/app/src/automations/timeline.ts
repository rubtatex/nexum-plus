import type { Scalar, TopicState } from '@nexumplus/core/api-types';

/** An action, in progress or to come, as the topic of an automation tells it. */
export interface ShownAction {
  /** The key of the action, `decision`, or `announced` by a script. */
  kind: string;
  path?: string;
  note?: string;
  target?: string;
  value?: Scalar;
  applied?: Scalar;
  durationMs?: number;
  startedAt?: string;
  drawn?: boolean;
  skipped?: boolean;
  pass?: number;
  passes?: number;
}

/** One of the branches that run at once. */
export interface Lane {
  number: number;
  now: ShownAction | undefined;
  next: ShownAction | undefined;
}

/** A command that changed hands. */
export interface Held {
  /** `<device>.<capability>`. */
  target: string;
  kind: string;
  name: string;
}

export interface LogLine {
  number: number;
  at: string;
  level: string;
  code: string;
  text: string;
  target: string | null;
}

export interface Timeline {
  running: boolean;
  startedAt: string | null;
  startedBy: string | null;
  startedByName: string | null;
  result: string | null;
  endedAt: string | null;
  error: { code: string; message: string; place: string | null } | undefined;
  /** What a script last drew. */
  drawn: number[];
  lanes: Lane[];
  taken: Held[];
  took: Held[];
  /** The latest first. */
  log: LogLine[];
}

/** Puts the keys of the topic `automation/<id>` together. Lanes keep their numbers, which may have holes. */
export function readTimeline(state: TopicState): Timeline {
  const lanes = new Map<number, Record<'now' | 'next', Record<string, Scalar>>>();
  const log = new Map<number, Record<string, Scalar>>();
  const held = { taken: new Map<string, Record<string, Scalar>>(), took: new Map<string, Record<string, Scalar>>() };

  for (const [key, value] of Object.entries(state)) {
    const [root, ...rest] = key.split('.');
    const field = rest.at(-1)!;
    if (root === 'lane') {
      const [number, when] = rest;
      if (when !== 'now' && when !== 'next') continue;
      const lane = lanes.get(Number(number)) ?? { now: {}, next: {} };
      lane[when][field] = value;
      lanes.set(Number(number), lane);
    } else if (root === 'log') {
      log.set(Number(rest[0]), { ...log.get(Number(rest[0])), [field]: value });
    } else if (root === 'taken' || root === 'took') {
      const target = rest.slice(0, -1).join('.');
      held[root].set(target, { ...held[root].get(target), [field]: value });
    }
  }

  const text = (value: Scalar | undefined) => (typeof value === 'string' ? value : null);
  const toAction = (fields: Record<string, Scalar>) => (typeof fields.kind === 'string' ? (fields as unknown as ShownAction) : undefined);
  const toHeld = (of: Map<string, Record<string, Scalar>>): Held[] =>
    [...of].map(([target, { kind, name }]) => ({ target, kind: String(kind), name: String(name ?? '') }));
  const code = text(state.errorCode);

  return {
    running: state.running === true,
    startedAt: text(state.startedAt),
    startedBy: text(state.startedBy),
    startedByName: text(state.startedByName),
    result: text(state.result),
    endedAt: text(state.endedAt),
    error: code === null ? undefined : { code, message: text(state.errorMessage) ?? '', place: text(state.errorPlace) },
    drawn: text(state.drawn)?.split(' ').map(Number) ?? [],
    lanes: [...lanes]
      .sort(([a], [b]) => a - b)
      .map(([number, { now, next }]) => ({ number, now: toAction(now), next: toAction(next) })),
    taken: toHeld(held.taken),
    took: toHeld(held.took),
    log: [...log]
      .sort(([a], [b]) => b - a)
      .map(([number, line]) => ({ number, target: null, ...line }) as unknown as LogLine),
  };
}

/** Those that say something: the one that waits for others is told by them. */
export function mainLanes(lanes: readonly Lane[]): Lane[] {
  const busy = lanes.filter(({ now }) => now && now.kind !== 'together');
  return busy.length > 0 ? busy : [...lanes];
}

export interface Progress {
  elapsedMs: number;
  /** Undefined when nobody knows how long it lasts. */
  remainingMs: number | undefined;
}

/** How far an action is, for whoever knows what time it is for the server. */
export function progressOf({ startedAt, durationMs }: ShownAction, now: number): Progress | undefined {
  const start = Date.parse(startedAt ?? '');
  if (Number.isNaN(start)) return undefined;
  const elapsed = Math.max(0, now - start);
  if (durationMs === undefined) return { elapsedMs: elapsed, remainingMs: undefined };
  return { elapsedMs: Math.min(elapsed, durationMs), remainingMs: Math.max(0, durationMs - elapsed) };
}
