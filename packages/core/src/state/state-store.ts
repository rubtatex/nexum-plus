import type { Permission } from '../access/permissions.ts';
import type { Scalar, TopicState } from './topic-state.ts';

export const DEFAULT_INTERVAL_MS = 100;

export interface TopicWriter {
  set(key: string, value: Scalar): void;
  update(values: TopicState): void;
  delete(key: string): void;
}

export interface TopicOptions {
  name: string;
  /** Needed to subscribe. The store does not check it: whoever exposes the topic does. */
  permission: Permission;
  /** At most one patch is sent per interval. */
  intervalMs?: number;
  /**
   * Starts producing values when the first subscriber arrives and returns how to stop, called when
   * the last one leaves. Values written before it returns are part of the first snapshot. The
   * writer it receives does nothing once stopped, so late asynchronous results are harmless.
   */
  start?: (writer: TopicWriter) => () => void;
  /**
   * Keep values while nobody is subscribed. By default a topic with a producer forgets them, so
   * that a new subscriber never receives outdated values.
   */
  retain?: boolean;
}

/** Values that changed since the previous patch. Encoded once, however many clients receive it. */
export class Patch {
  readonly topic: string;
  readonly changes: TopicState;
  readonly removed: string[];
  #encoded: string | undefined;

  constructor(topic: string, changes: TopicState, removed: string[]) {
    this.topic = topic;
    this.changes = changes;
    this.removed = removed;
  }

  get encoded(): string {
    return (this.#encoded ??= JSON.stringify({
      type: 'patch',
      topic: this.topic,
      changes: this.changes,
      removed: this.removed,
    }));
  }
}

export type PatchListener = (patch: Patch) => void;

type ErrorReporter = (error: unknown, topic: string) => void;

/**
 * Live state shared with clients: each topic is a flat set of values. Subscribers get the whole
 * state once, then only what changed, grouped.
 */
export class StateStore {
  readonly #topics = new Map<string, Topic>();
  readonly #onError: ErrorReporter;

  constructor({ onError }: { onError: ErrorReporter }) {
    this.#onError = onError;
  }

  /** Declares a topic and returns its writer, usable at any time whether or not someone listens. */
  define(options: TopicOptions): TopicWriter {
    if (this.#topics.has(options.name)) throw new Error(`Topic "${options.name}" is already defined`);
    const topic = new Topic(options, this.#onError);
    this.#topics.set(options.name, topic);
    return topic.createWriter();
  }

  /** Withdraws a topic whose subject no longer exists, and tells its subscribers. */
  remove(name: string): void {
    const topic = this.#topics.get(name);
    this.#topics.delete(name);
    topic?.remove();
  }

  /** The present values, whether or not someone is subscribed. */
  read(name: string): TopicState | undefined {
    return this.#topics.get(name)?.read();
  }

  /** The permission needed to subscribe, or undefined when the topic does not exist. */
  permissionFor(name: string): Permission | undefined {
    return this.#topics.get(name)?.permission;
  }

  /**
   * Returns the state every subscriber currently has; patches passed to `listener` apply on top of
   * it. `onRemoved` is called if the topic is withdrawn, after which nothing more comes. Throws when
   * the topic does not exist or its producer fails to start.
   */
  subscribe(
    name: string,
    listener: PatchListener,
    onRemoved: () => void = () => {},
  ): { state: TopicState; unsubscribe: () => void } {
    const topic = this.#topics.get(name);
    if (!topic) throw new Error(`Unknown topic "${name}"`);
    return { state: topic.subscribe(listener, onRemoved), unsubscribe: () => topic.unsubscribe(listener) };
  }

  /** Drops every subscriber, which stops every producer. */
  close(): void {
    for (const topic of this.#topics.values()) topic.close();
  }
}

class Topic {
  readonly name: string;
  readonly permission: Permission;
  readonly #intervalMs: number;
  readonly #start: TopicOptions['start'];
  readonly #retain: boolean;
  readonly #onError: ErrorReporter;

  readonly #current = new Map<string, Scalar>();
  /** What subscribers have been told, so that a value that changed and came back is not sent. */
  readonly #sent = new Map<string, Scalar>();
  readonly #dirty = new Set<string>();
  readonly #listeners = new Map<PatchListener, () => void>();
  #timer: NodeJS.Timeout | undefined;
  #lastPatchAt = -Infinity;
  #stop: (() => void) | undefined;

  constructor(options: TopicOptions, onError: ErrorReporter) {
    this.name = options.name;
    this.permission = options.permission;
    this.#intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.#start = options.start;
    this.#retain = options.retain ?? options.start === undefined;
    this.#onError = onError;
  }

  createWriter(isActive: () => boolean = () => true): TopicWriter {
    const set = (key: string, value: Scalar) => {
      if (isActive()) this.#set(key, value);
    };
    return {
      set,
      update: (values) => {
        for (const [key, value] of Object.entries(values)) set(key, value);
      },
      delete: (key) => {
        if (isActive() && this.#current.delete(key)) this.#markDirty(key);
      },
    };
  }

  read(): TopicState {
    return Object.fromEntries(this.#current);
  }

  subscribe(listener: PatchListener, onRemoved: () => void): TopicState {
    const isFirst = this.#listeners.size === 0;
    this.#listeners.set(listener, onRemoved);
    if (isFirst) {
      try {
        this.#startProducer();
      } catch (error) {
        this.#listeners.delete(listener);
        this.#idle();
        throw error;
      }
      // Nobody has been told anything yet: start from the present.
      this.#cancelPatch();
      this.#sent.clear();
      for (const [key, value] of this.#current) this.#sent.set(key, value);
    }
    // For a later subscriber, values still waiting to be sent arrive with everyone's next patch.
    return Object.fromEntries(this.#sent);
  }

  unsubscribe(listener: PatchListener): void {
    if (this.#listeners.delete(listener) && this.#listeners.size === 0) this.#idle();
  }

  close(): void {
    if (this.#listeners.size === 0) return;
    this.#listeners.clear();
    this.#idle();
  }

  remove(): void {
    const callbacks = [...this.#listeners.values()];
    this.close();
    for (const onRemoved of callbacks) onRemoved();
  }

  #startProducer(): void {
    if (!this.#start) return;
    let active = true;
    const deactivate = () => {
      active = false;
    };
    this.#stop = deactivate;
    const stop = this.#start(this.createWriter(() => active));
    this.#stop = () => {
      deactivate();
      stop();
    };
  }

  #idle(): void {
    this.#cancelPatch();
    this.#sent.clear();
    const stop = this.#stop;
    this.#stop = undefined;
    try {
      stop?.();
    } catch (error) {
      this.#onError(error, this.name);
    }
    if (!this.#retain) this.#current.clear();
  }

  #set(key: string, value: Scalar): void {
    // JSON has no NaN or Infinity: they would reach clients as null anyway.
    const next = typeof value === 'number' && !Number.isFinite(value) ? null : value;
    if (this.#current.get(key) === next) return;
    this.#current.set(key, next);
    this.#markDirty(key);
  }

  #markDirty(key: string): void {
    if (this.#listeners.size === 0) return;
    this.#dirty.add(key);
    // The first change after a quiet period leaves at once; the timer still groups writes made in
    // the same turn of the event loop.
    this.#timer ??= setTimeout(
      () => this.#sendPatch(),
      Math.max(0, this.#lastPatchAt + this.#intervalMs - performance.now()),
    );
  }

  #cancelPatch(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#dirty.clear();
  }

  #sendPatch(): void {
    this.#timer = undefined;
    const changes: [string, Scalar][] = [];
    const removed: string[] = [];
    for (const key of this.#dirty) {
      const value = this.#current.get(key);
      if (value === undefined) {
        if (this.#sent.delete(key)) removed.push(key);
      } else if (this.#sent.get(key) !== value) {
        this.#sent.set(key, value);
        changes.push([key, value]);
      }
    }
    this.#dirty.clear();
    if (changes.length === 0 && removed.length === 0) return;

    this.#lastPatchAt = performance.now();
    const patch = new Patch(this.name, Object.fromEntries(changes), removed);
    for (const listener of [...this.#listeners.keys()]) {
      try {
        listener(patch);
      } catch (error) {
        this.#onError(error, this.name);
      }
    }
  }
}
