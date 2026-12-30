import type { Capability, Problem } from '@nexumplus/core/api-types';
import { describe, expect, it } from 'vitest';
import { ServerClock } from '../src/api/server-clock.ts';
import * as edit from '../src/automations/content.ts';
import { parseDuration, toClock, unitOf, writeDuration } from '../src/automations/duration.ts';
import { mayGiveBack, readAutomations, startersOf } from '../src/automations/list.ts';
import { companionsOf, curveOf, nextPoint, setCompanion } from '../src/automations/points.ts';
import { byLine, byPlace, hasErrors, itemOf, placeOf } from '../src/automations/problems.ts';
import { mainLanes, progressOf, readTimeline } from '../src/automations/timeline.ts';
import { fit } from '../src/automations/values.ts';
import { isAskedFirst } from '../src/composables/automation-run.ts';

const LEVEL: Capability = { key: 'level', name: 'Level', kind: 'level', role: 'estim_intensity', sensitivity: 'high', safeValue: 0, min: 0, max: 100, step: 1 };
const LOCK: Capability = { key: 'lock', name: 'Lock', kind: 'toggle', role: 'lock', sensitivity: 'critical', safeValue: null };
const MODE: Capability = {
  key: 'mode',
  name: 'Mode',
  kind: 'choice',
  role: 'other',
  sensitivity: 'low',
  safeValue: null,
  options: [
    { value: 'a', label: 'A' },
    { value: 'b', label: 'B' },
  ],
};

describe('the timeline', () => {
  const state = {
    running: true,
    run: 'r1',
    startedAt: '2026-01-01T00:00:00.000Z',
    startedBy: 'user',
    startedByName: 'Alex',
    result: null,
    endedAt: null,
    errorCode: null,
    errorMessage: null,
    errorPlace: null,
    'lane.1.now.kind': 'together',
    'lane.4.now.kind': 'wait',
    'lane.4.now.durationMs': 5000,
    'lane.4.now.drawn': true,
    'lane.4.next.kind': 'set',
    'lane.4.next.target': 'box.level',
    'lane.4.next.value': 80,
    'lane.4.next.applied': 50,
    'lane.2.now.kind': 'play',
    'taken.box.level.kind': 'user',
    'taken.box.level.name': 'Sam',
    drawn: '3 4.5',
    'log.21.at': '2026-01-01T00:00:01.000Z',
    'log.21.level': 'info',
    'log.21.code': 'script',
    'log.21.text': 'one',
    'log.21.target': null,
    'log.22.at': '2026-01-01T00:00:02.000Z',
    'log.22.level': 'warning',
    'log.22.code': 'taken',
    'log.22.text': 'Taken by Sam',
    'log.22.target': 'box.level',
  };

  it('puts the keys together, whatever the numbers of the lanes', () => {
    const { lanes, taken, log, drawn, error } = readTimeline(state);
    expect(lanes.map(({ number }) => number)).toEqual([1, 2, 4]);
    expect(lanes[2]).toEqual({
      number: 4,
      now: { kind: 'wait', durationMs: 5000, drawn: true },
      next: { kind: 'set', target: 'box.level', value: 80, applied: 50 },
    });
    expect(lanes[1]!.next).toBeUndefined();
    expect(taken).toEqual([{ target: 'box.level', kind: 'user', name: 'Sam' }]);
    expect(log.map(({ number }) => number)).toEqual([22, 21]);
    expect(drawn).toEqual([3, 4.5]);
    expect(error).toBeUndefined();
  });

  it('says why the last run failed', () => {
    const { running, error } = readTimeline({ running: false, result: 'failed', errorCode: 'script_failed', errorMessage: 'Oops', errorPlace: 'line 3' });
    expect(running).toBe(false);
    expect(error).toEqual({ code: 'script_failed', message: 'Oops', place: 'line 3' });
  });

  it('leaves out the lane that only waits for the others', () => {
    const { lanes } = readTimeline(state);
    expect(mainLanes(lanes).map(({ number }) => number)).toEqual([2, 4]);
    expect(mainLanes(lanes.slice(0, 1)).map(({ number }) => number)).toEqual([1]);
  });

  it('knows how far an action is', () => {
    const startedAt = '2026-01-01T00:00:00.000Z';
    const at = (ms: number) => Date.parse(startedAt) + ms;
    expect(progressOf({ kind: 'wait', startedAt, durationMs: 5000 }, at(2000))).toEqual({ elapsedMs: 2000, remainingMs: 3000 });
    expect(progressOf({ kind: 'wait', startedAt, durationMs: 5000 }, at(9000))).toEqual({ elapsedMs: 5000, remainingMs: 0 });
    expect(progressOf({ kind: 'wait', startedAt, durationMs: 5000 }, at(-10))).toEqual({ elapsedMs: 0, remainingMs: 5000 });
    expect(progressOf({ kind: 'wait_until', startedAt }, at(2000))).toEqual({ elapsedMs: 2000, remainingMs: undefined });
    expect(progressOf({ kind: 'wait' }, at(0))).toBeUndefined();
  });
});

describe('the clock of the server', () => {
  it('follows the latest moment the server told', () => {
    const clock = new ServerClock();
    const offset = () => Math.round((clock.now() - Date.now()) / 1000);
    clock.note(1_000_000, 2_000_000);
    expect(offset()).toBe(-1000);
    clock.note(1_000_000, 2_050_000);
    expect(offset()).toBe(-1000);
    clock.note(1_100_000, 2_060_000);
    expect(offset()).toBe(-960);
    clock.noteDate(500_000, 2_070_000, 2_070_000);
    expect(offset()).toBe(-1570);
    clock.note(Number.NaN);
    expect(offset()).toBe(-1570);
  });
});

describe('the list', () => {
  it('is in the order of the server', () => {
    const one = (id: string, order: number, more = {}) => ({
      [`${id}.name`]: id.toUpperCase(),
      [`${id}.order`]: order,
      [`${id}.revision`]: 'r',
      [`${id}.enabled`]: true,
      [`${id}.running`]: false,
      [`${id}.kind`]: 'rules',
      [`${id}.icon`]: null,
      [`${id}.startRefusal`]: null,
      ...more,
    });
    const list = readAutomations({ ...one('b', 2, { 'b.startRefusal': 'not_a_starter', 'b.kind': 'script' }), ...one('a', 1) });
    expect(list.map(({ id }) => id)).toEqual(['a', 'b']);
    expect(list[1]).toMatchObject({ name: 'B', kind: 'script', startRefusal: 'not_a_starter' });
  });

  it('tells who may give a command back from who may start it', () => {
    expect(mayGiveBack({ startRefusal: null })).toBe(true);
    expect(mayGiveBack({ startRefusal: 'automation_disabled' })).toBe(true);
    expect(mayGiveBack({ startRefusal: 'not_a_starter' })).toBe(false);
    expect(mayGiveBack({ startRefusal: 'forbidden' })).toBe(false);
  });

  it('tells nobody from everyone among the starters', () => {
    expect([null, ['user'], []].map(startersOf)).toEqual(['everyone', 'roles', 'nobody']);
  });

  it('asks first only when something critical may move', () => {
    expect(isAskedFirst({ confirm: [] })).toBe(false);
    expect(isAskedFirst({ confirm: [{ device: 'box', capability: 'lock' }] })).toBe(true);
  });
});

describe('durations', () => {
  it.each([
    ['1h30m', 5_400_000],
    ['1.5s', 1_500],
    ['500ms', 500],
    ['0s', 0],
  ])('%s is read and written the same', (text, ms) => {
    expect(parseDuration(text)).toBe(ms);
    expect(writeDuration(ms)).toBe(text);
  });
  it.each(['', '5', '1.5h', 'soon', 5])('%o is not one', (text) => expect(parseDuration(text)).toBeUndefined());
  it('are shown in the unit that suits, and as a clock', () => {
    expect([500, 90_000, 120_000, 3_600_000].map(unitOf)).toEqual(['ms', 's', 'min', 'h']);
    expect([9_900, 750_000, 3_900_000].map(toClock)).toEqual(['0:09', '12:30', '1:05:00']);
  });
});

describe('editing a content', () => {
  const content = {
    'x-unknown': { kept: true },
    triggers: [{ time: '20:00' }],
    actions: [
      { set: 'box.level', to: 5, future: 1 },
      { repeat: 2, actions: [{ wait: '1s' }] },
      { choose: [{ if: { device: 'box', is: 'available' }, actions: [] }], else: [{ finish: 'safe' }] },
    ],
  };

  it('changes one thing, and keeps what it does not know', () => {
    const next = edit.write(content, '/actions/0/to', 9);
    expect(next.actions[0]).toEqual({ set: 'box.level', to: 9, future: 1 });
    expect(next['x-unknown']).toBe(content['x-unknown']);
    expect(next.actions[1]).toBe(content.actions[1]);
    expect(content.actions[0]!.to).toBe(5);
    expect(edit.write(content, '/actions/0/future', undefined).actions[0]).toEqual({ set: 'box.level', to: 5 });
  });

  it('adds to a list that was not there, and drops one that means nothing once empty', () => {
    const added = edit.insert(content, '/conditions', 0, { device: 'box', is: 'available' });
    expect(edit.read(added, '/conditions/0/device')).toBe('box');
    expect(edit.remove(added, '/conditions/0')).not.toHaveProperty('conditions');
    expect(edit.remove(content, '/triggers/0')).not.toHaveProperty('triggers');
    expect(edit.remove(content, '/actions/2/else/0').actions[2]).not.toHaveProperty('else');
    expect(edit.remove(content, '/actions/1/actions/0').actions[1]).toEqual({ repeat: 2, actions: [] });
  });

  it('duplicates next to the original', () => {
    const next = edit.duplicate(content, '/actions/1');
    expect(next.actions).toHaveLength(4);
    expect(next.actions[2]).toEqual(content.actions[1]);
    expect(next.actions[2]).not.toBe(content.actions[1]);
  });

  it('moves an action through every list and back', () => {
    const places: string[] = [];
    let at: { content: typeof content; path: string } | undefined = { content, path: '/actions/0' };
    while (at) {
      places.push(at.path);
      expect(edit.read(at.content, at.path)).toBe(content.actions[0]);
      at = edit.move(at.content, at.path, 1);
    }
    expect(places).toEqual([
      '/actions/0',
      '/actions/0/actions/0',
      '/actions/0/actions/1',
      '/actions/1',
      '/actions/1/choose/0/actions/0',
      '/actions/1/else/0',
      '/actions/1/else/1',
      '/actions/2',
    ]);
    const there = edit.move(content, '/actions/0', 1)!;
    expect(edit.move(there.content, there.path, -1)).toEqual({ content, path: '/actions/0' });
    expect(edit.move(content, '/actions/0', -1)).toBeUndefined();
  });

  it('never chooses a device by itself', () => {
    for (const kind of ['set', 'act', 'play', 'end_pattern'] as const) expect(edit.newAction(kind)[kind]).toBe('');
    expect(edit.newTrigger('capability').capability).toBe('');
  });

  it('tells kinds apart', () => {
    expect(content.actions.map(edit.kindOf)).toEqual(['set', 'repeat', 'choose']);
    expect(edit.kindOf({ later: 1 })).toBeUndefined();
    expect(edit.conditionKindOf({ days: ['mon'] })).toBe('time');
  });
});

describe('values', () => {
  it('are kept when they suit what they are now for', () => {
    expect(fit(LEVEL, 7)).toBe(7);
    expect(fit(LEVEL, { between: [1, 2] })).toEqual({ between: [1, 2] });
    expect(fit(MODE, 'b')).toBe('b');
    expect(fit(undefined, 'anything')).toBe('anything');
  });
  it('are otherwise the ones that do the least', () => {
    expect(fit(LEVEL, true)).toBe(0);
    expect(fit(LOCK, 5)).toBe(false);
    expect(fit(MODE, 5)).toBe('a');
  });
});

describe('the points of a pattern', () => {
  const points = [
    { at: '0s', value: 0 },
    { at: '2s', value: 10 },
  ];
  it('go on at the same pace', () => {
    expect(nextPoint(points)).toEqual({ at: '4s', value: 10 });
    expect(nextPoint([])).toEqual({ at: '0s', value: 0 });
  });
  it('all have the same companions, or none', () => {
    const along = setCompanion(points, 'frequency', 50);
    expect(along).toEqual([
      { at: '0s', value: 0, with: { frequency: 50 } },
      { at: '2s', value: 10, with: { frequency: 50 } },
    ]);
    expect(setCompanion(along, 'frequency', undefined)).toEqual(points);
    expect(companionsOf(along, { ...LEVEL, pattern: { stepMs: 25, pointsPerFrame: 4, with: ['width'] } })).toEqual(['width', 'frequency']);
  });
  it('are drawn', () => {
    expect(curveOf(points, false, undefined)).toBe('0.0,95.0 100.0,5.0 100.0,5.0');
    expect(curveOf(points, true, 4000)).toBe('0.0,95.0 50.0,95.0 50.0,5.0 100.0,5.0');
    expect(curveOf(points.slice(0, 1), false, undefined)).toBeUndefined();
  });
});

describe('the places of problems', () => {
  const problem = (path: string, changes: Partial<Problem> = {}): Problem => ({ severity: 'error', code: 'x', message: '', path, line: null, column: null, ...changes });

  it('are the closest on screen, and never nowhere', () => {
    const shown = new Set(['', '/actions/0', '/actions/0/to']);
    const at = (path: string) => placeOf(path, (place) => shown.has(place));
    expect(at('/actions/0/to/between/1')).toBe('/actions/0/to');
    expect(at('/actions/0/over')).toBe('/actions/0');
    expect(at('/actions/5')).toBe('');
    const places = byPlace([problem('/actions/0/note', { severity: 'warning' }), problem('/actions/0')], (place) => shown.has(place));
    expect(places.get('/actions/0')!.map(({ severity }) => severity)).toEqual(['error', 'warning']);
  });

  it('are lines of the text', () => {
    const lines = byLine([problem('', { line: 2 }), problem('/a', { line: 2 }), problem('/b', { line: 9 }), problem('/c')], 3);
    expect(lines.get(2)).toHaveLength(2);
    expect(lines.get(0)).toHaveLength(2);
  });

  it('say which item to open', () => {
    expect(itemOf('/actions/2/to')).toBe('/actions/2');
    expect(itemOf('/actions/2/choose/0/if/is')).toBe('/actions/2/choose/0');
    expect(itemOf('/actions/2/choose/0/actions/1/set')).toBe('/actions/2/choose/0/actions/1');
    expect(itemOf('/actions/2/else/1/wait')).toBe('/actions/2/else/1');
    expect(itemOf('/conditions/0/all/1')).toBe('/conditions/0');
    expect(itemOf('/when_running')).toBeUndefined();
  });

  it('tells warnings from errors', () => {
    expect(hasErrors([problem('', { severity: 'warning' })])).toBe(false);
    expect(hasErrors([problem('')])).toBe(true);
  });
});
