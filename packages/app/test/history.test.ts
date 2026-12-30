import { describe, expect, it } from 'vitest';
import { drawCurve, pointAt, pointsFor, summaryOf, toScale, toSegments, toTicks, type Frame, type ReadPoint } from '../src/history/curve.ts';
import { countFilters, isWanted, readFilter, toRequest, writeFilter } from '../src/history/filters.ts';
import { byDay, readLines, toRuns } from '../src/history/lines.ts';
import { fakeLine, toLogState } from './live-setup.ts';

const point = (ms: number, value: number | null, spread = 0): ReadPoint => ({
  at: new Date(ms).toISOString(),
  lowest: value === null ? null : value - spread,
  highest: value === null ? null : value + spread,
  mean: value,
  last: value,
});
const frame: Frame = { from: 0, to: 100, scale: { min: 0, max: 10, ticks: [] }, width: 100, height: 10 };

describe('a curve', () => {
  it('is cut where nobody knew the value, said or not', () => {
    const points = [point(0, 1), point(10, 2), point(20, null), point(40, 3), point(70, 4)];
    const segments = toSegments(points, 10, 0, 100);
    expect(segments.map((segment) => segment.map(({ start }) => start))).toEqual([[0, 10], [40], [70]]);
  });

  it('keeps to the period', () => {
    const segments = toSegments([point(-20, 9), point(-5, 1), point(5, 2), point(95, 3), point(105, 9)], 10, 0, 100);
    expect(segments.flat().map(({ start, end }) => [start, end])).toEqual([
      [0, 5],
      [5, 15],
      [95, 100],
    ]);
  });

  it('shows a single point, and what is between the lowest and the highest', () => {
    const { line, band } = drawCurve(toSegments([point(40, 5, 2)], 10, 0, 100), frame, false);
    expect(line).toBe('M40 5L45 5L50 5');
    expect(band).toBe('M40 3L45 3L50 3L50 7L45 7L40 7Z');
  });

  it('starts again after a gap, and steps for a switch', () => {
    const segments = toSegments([point(0, 0), point(10, 10), point(20, null), point(30, 10)], 10, 0, 100);
    expect(drawCurve(segments, frame, true).line).toBe('M0 10L10 10L10 0L20 0M30 0L40 0');
    expect(drawCurve([], frame, false)).toEqual({ line: '', band: '' });
  });

  it('has the range of the capability as its scale, or round numbers around what was measured', () => {
    expect(toScale({ kind: 'level', min: 0, max: 100 }, toSegments([point(0, 40)], 10, 0, 100))).toEqual({ min: 0, max: 100, ticks: [0, 25, 50, 75, 100] });
    expect(toScale({ kind: 'level', min: 0, max: 100 }, toSegments([point(0, 130)], 10, 0, 100)).max).toBeGreaterThanOrEqual(130);
    const free = toScale({ kind: 'number', min: null, max: null }, toSegments([point(0, 21.3), point(10, 22.9)], 10, 0, 100));
    expect(free.min).toBeLessThanOrEqual(21.3);
    expect(free.max).toBeGreaterThanOrEqual(22.9);
    expect(free.ticks).toContain(22);
    expect(toScale({ kind: 'number', min: null, max: null }, toSegments([point(0, 7)], 10, 0, 100))).toMatchObject({ min: 6, max: 8 });
    expect(toScale({ kind: 'number', min: null, max: null }, []).ticks.length).toBeGreaterThan(1);
    expect(toScale({ kind: 'toggle', min: null, max: null }, [])).toEqual({ min: 0, max: 1, ticks: [0, 1] });
  });

  it('is drawn whole, however many points it has', () => {
    const points = Array.from({ length: 2_000 }, (_, index) => point(index, index % 10));
    const segments = toSegments(points, 1, 0, 2_000);
    expect(segments).toHaveLength(1);
    expect(drawCurve(segments, { ...frame, to: 2_000 }, false).line.split('L')).toHaveLength(2_002);
  });

  it('says what is under the pointer, and nothing in a gap', () => {
    const points = toSegments([point(0, 1), point(10, 2), point(20, null), point(30, 3)], 10, 0, 100).flat();
    expect([0, 9.9, 10, 25, 35, 99].map((at) => pointAt(points, at)?.mean)).toEqual([1, 1, 2, undefined, 3, undefined]);
    expect(summaryOf(points)).toEqual({ lowest: 1, highest: 3, last: 3 });
    expect(summaryOf([])).toBeUndefined();
  });

  it('has round times, no more than fit, and as many points as the width can show', () => {
    const from = new Date(2026, 0, 1, 10, 20).getTime();
    const hours = toTicks(from, from + 24 * 3_600_000, 5);
    expect(hours.length).toBeGreaterThan(1);
    expect(hours.length).toBeLessThanOrEqual(5);
    expect(hours.every(({ at }) => new Date(at).getMinutes() === 0)).toBe(true);
    expect(hours.filter(({ isDay }) => isDay)).toHaveLength(1);
    const days = toTicks(from, from + 30 * 86_400_000, 4);
    expect(days.length).toBeLessThanOrEqual(4);
    expect(days.every(({ isDay }) => isDay)).toBe(true);
    expect([10, 322, 330, 9_000].map(pointsFor)).toEqual([100, 200, 200, 2_000]);
  });
});

describe('the filters of the log', () => {
  it('come back from the address as they went', () => {
    const filter = {
      device: 'box',
      capability: 'power',
      account: '1',
      token: 't',
      automation: 'evening',
      kind: 'commands' as const,
      outcomes: ['refused' as const, 'failed' as const],
      period: 'custom' as const,
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-02T00:00:00.000Z',
    };
    expect(readFilter(writeFilter(filter) as Parameters<typeof readFilter>[0])).toEqual(filter);
    expect(countFilters(filter)).toBe(8);
    expect(writeFilter({})).toEqual({});
  });

  it('leave out what means nothing', () => {
    expect(readFilter({ capability: 'power', kind: 'x', outcome: ['refused', 'x'], period: 'x', from: 'x', to: null })).toEqual({ outcomes: ['refused'] });
    expect(readFilter({ period: '24h', from: '2026-01-01T00:00:00.000Z' })).toEqual({ period: '24h' });
    expect(readFilter({ from: '2026-01-01T00:00:00.000Z' })).toEqual({ period: 'custom', from: '2026-01-01T00:00:00.000Z' });
  });

  it('ask by the time of the server, from the start of the day where the browser is', () => {
    const now = new Date(2026, 0, 10, 15, 30).getTime();
    expect(toRequest({ period: 'today' }, now)).toEqual({ from: new Date(2026, 0, 10).toISOString() });
    expect(toRequest({ period: '24h' }, now)).toEqual({ from: new Date(now - 86_400_000).toISOString() });
    expect(toRequest({ kind: 'automations', outcomes: ['failed'] }, now)).toEqual({
      kind: ['automation_started', 'automation_ended', 'automation_taken', 'automation_given_back', 'not_kept'],
      outcome: ['failed'],
    });
  });

  it('hold for live lines too', () => {
    const line = fakeLine(1);
    expect(isWanted(line, {})).toBe(true);
    expect(isWanted(line, { device: 'box', capability: 'power', account: '1', kind: ['command'] })).toBe(true);
    for (const request of [{ device: 'other' }, { token: 't' }, { automation: 'a' }, { kind: ['pattern' as const] }, { outcome: ['refused' as const] }, { from: '2027-01-01T00:00:00.000Z' }, { to: '2025-01-01T00:00:00.000Z' }]) {
      expect(isWanted(line, request)).toBe(false);
    }
  });
});

describe('the lines of the topic', () => {
  it('are whole, and the same object while they do not change', () => {
    const lines = [fakeLine(1), fakeLine(2, { growing: true })];
    const before = readLines(toLogState(lines));
    expect([...before.values()]).toEqual(lines);
    const after = readLines(toLogState([lines[0]!, { ...lines[1]!, last: 9 }]), before);
    expect(after.get(1)).toBe(before.get(1));
    expect(after.get(2)).toMatchObject({ last: 9 });
    expect(after.get(2)).not.toBe(before.get(2));
  });

  it('are gathered by day, and into runs', () => {
    const [first, second] = [new Date(2026, 0, 1, 12).toISOString(), new Date(2026, 0, 2, 12).toISOString()];
    const days = byDay([fakeLine(3, { at: second }), fakeLine(2, { at: first }), fakeLine(1, { at: first })]);
    expect(days.map(({ lines }) => lines.map(({ id }) => id))).toEqual([[3], [2, 1]]);
    const runs = toRuns([
      fakeLine(4, { kind: 'automation_started', run: 'b' }),
      fakeLine(3, { kind: 'automation_ended', run: 'a' }),
      fakeLine(2, { kind: 'automation_started', run: 'a' }),
    ]);
    expect(runs.map(({ id, started, ended }) => [id, started?.id, ended?.id])).toEqual([
      ['b', 4, undefined],
      ['a', 2, 3],
    ]);
  });
});
