import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StateStore, type Patch, type TopicOptions, type TopicWriter } from '../src/state/state-store.ts';

const topic = (options: Partial<TopicOptions> = {}): TopicOptions => ({
  name: 't',
  permission: 'system.view',
  ...options,
});

describe('StateStore', () => {
  const onError = vi.fn();
  let store: StateStore;
  let patches: Pick<Patch, 'changes' | 'removed'>[];
  const listener = ({ changes, removed }: Patch) => void patches.push({ changes, removed });

  beforeEach(() => {
    vi.useFakeTimers();
    onError.mockClear();
    store = new StateStore({ onError });
    patches = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('refuses to define a topic twice or to subscribe to an unknown one', () => {
    store.define(topic());
    expect(() => store.define(topic())).toThrow('already defined');
    expect(() => store.subscribe('nope', listener)).toThrow('Unknown topic');
    expect(store.permissionFor('t')).toBe('system.view');
    expect(store.permissionFor('nope')).toBeUndefined();
  });

  it('gives the whole state on subscription, then only what changed', () => {
    const writer = store.define(topic());
    writer.update({ a: 1, b: 'x', c: true });
    expect(store.subscribe('t', listener).state).toEqual({ a: 1, b: 'x', c: true });

    writer.update({ a: 2, b: 'x', c: true });
    vi.runAllTimers();
    expect(patches).toEqual([{ changes: { a: 2 }, removed: [] }]);
  });

  it('sends nothing when values are rewritten unchanged, or change and come back', () => {
    const writer = store.define(topic());
    writer.set('a', 1);
    store.subscribe('t', listener);

    writer.set('a', 1);
    writer.set('a', 2);
    writer.set('a', 1);
    writer.set('new', 1);
    writer.delete('new');
    vi.runAllTimers();
    expect(patches).toEqual([]);
  });

  it('reports removed keys, and a removed key written again as a change', () => {
    const writer = store.define(topic());
    writer.update({ a: 1, b: 2 });
    store.subscribe('t', listener);

    writer.delete('a');
    writer.delete('never existed');
    writer.delete('b');
    writer.set('b', 3);
    vi.runAllTimers();
    expect(patches).toEqual([{ changes: { b: 3 }, removed: ['a'] }]);
  });

  it('sends at most one patch per interval, carrying the latest values', () => {
    const writer = store.define(topic({ intervalMs: 100 }));
    store.subscribe('t', listener);

    // 1000 writes over one second.
    for (let i = 1; i <= 1000; i += 1) {
      writer.set('n', i);
      vi.advanceTimersByTime(1);
    }
    vi.runAllTimers();
    expect(patches.length).toBeGreaterThanOrEqual(10);
    expect(patches.length).toBeLessThanOrEqual(11);
    expect(patches.at(-1)?.changes).toEqual({ n: 1000 });
  });

  it('sends the first change after a quiet period without waiting for the interval', () => {
    const writer = store.define(topic({ intervalMs: 100 }));
    store.subscribe('t', listener);
    writer.set('a', 1);
    writer.set('b', 1);
    vi.advanceTimersByTime(1);
    expect(patches).toEqual([{ changes: { a: 1, b: 1 }, removed: [] }]);

    writer.set('a', 2);
    vi.advanceTimersByTime(50);
    expect(patches).toHaveLength(1);
    vi.advanceTimersByTime(50);
    expect(patches).toHaveLength(2);
  });

  it('keeps a late subscriber consistent with the others', () => {
    const writer = store.define(topic({ intervalMs: 100 }));
    store.subscribe('t', listener);
    writer.set('a', 1);
    vi.advanceTimersByTime(1);
    writer.set('a', 2); // waiting for the next patch

    let late: Record<string, unknown> = {};
    const { state } = store.subscribe('t', ({ changes }) => {
      late = { ...late, ...changes };
    });
    late = { ...state };
    expect(late).toEqual({ a: 1 });
    vi.runAllTimers();
    expect(late).toEqual({ a: 2 });
  });

  it('turns numbers JSON cannot express into null', () => {
    const writer = store.define(topic());
    writer.update({ a: NaN, b: Infinity });
    expect(store.subscribe('t', listener).state).toEqual({ a: null, b: null });
  });

  it('sets no timer while nobody is subscribed', () => {
    store.define(topic()).set('a', 1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps serving other subscribers when one throws', () => {
    const writer = store.define(topic());
    store.subscribe('t', () => {
      throw new Error('broken');
    });
    store.subscribe('t', listener);
    writer.set('a', 1);
    vi.runAllTimers();
    expect(patches).toHaveLength(1);
    expect(onError).toHaveBeenCalledOnce();
  });

  describe('producers', () => {
    let writer: TopicWriter;
    const stop = vi.fn();
    const start = vi.fn((given: TopicWriter) => {
      writer = given;
      given.set('initial', true);
      return stop;
    });

    beforeEach(() => {
      start.mockClear();
      stop.mockClear();
    });

    it('run from the first subscriber to the last', () => {
      store.define(topic({ start }));
      expect(start).not.toHaveBeenCalled();

      const first = store.subscribe('t', listener);
      expect(first.state).toEqual({ initial: true });
      const second = store.subscribe('t', () => {});
      expect(start).toHaveBeenCalledOnce();

      first.unsubscribe();
      first.unsubscribe();
      expect(stop).not.toHaveBeenCalled();
      second.unsubscribe();
      expect(stop).toHaveBeenCalledOnce();

      store.subscribe('t', listener);
      expect(start).toHaveBeenCalledTimes(2);
    });

    it('cannot write once stopped, and leave no outdated values behind', () => {
      store.define(topic({ start }));
      const { unsubscribe } = store.subscribe('t', listener);
      writer.set('old', 1);
      const stopped = writer;
      unsubscribe();
      expect(vi.getTimerCount()).toBe(0);
      stopped.set('late', 1);

      expect(store.subscribe('t', listener).state).toEqual({ initial: true });
      stopped.set('later', 1);
      vi.runAllTimers();
      expect(patches).toEqual([]);
    });

    it('can keep their values when asked to', () => {
      store.define(topic({ start, retain: true }));
      const { unsubscribe } = store.subscribe('t', listener);
      writer.set('kept', 1);
      unsubscribe();
      expect(store.subscribe('t', listener).state).toEqual({ initial: true, kept: 1 });
    });

    it('that fail to start leave the topic usable for the next attempt', () => {
      start.mockImplementationOnce(() => {
        throw new Error('no hardware');
      });
      store.define(topic({ start }));
      expect(() => store.subscribe('t', listener)).toThrow('no hardware');
      expect(store.subscribe('t', listener).state).toEqual({ initial: true });
    });

    it('are stopped when the store closes', () => {
      store.define(topic({ start }));
      store.subscribe('t', listener);
      store.close();
      expect(stop).toHaveBeenCalledOnce();
    });
  });
});
