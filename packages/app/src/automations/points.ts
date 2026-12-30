import type { Capability } from '@nexumplus/core/api-types';
import { isFields } from './content.ts';
import { parseDuration, writeDuration } from './duration.ts';

const timeOf = (point: unknown) => (isFields(point) ? (parseDuration(point.at) ?? 0) : 0);

/** As far after the last one as that is from the one before, with the same values. */
export function nextPoint(points: readonly unknown[]): Record<string, unknown> {
  const last = points.at(-1);
  if (!isFields(last)) return { at: '0s', value: 0 };
  const at = timeOf(last);
  const gap = points.length > 1 ? at - timeOf(points.at(-2)) : 0;
  return { ...structuredClone(last), at: writeDuration(at + (gap > 0 ? gap : 1_000)) };
}

/** What may change along: what the device can, and what the points already have. */
export function companionsOf(points: readonly unknown[], capability: Capability | undefined): string[] {
  const possible = capability && 'pattern' in capability ? (capability.pattern?.with ?? []) : [];
  const present = points.flatMap((point) => (isFields(point) && isFields(point.with) ? Object.keys(point.with) : []));
  return [...new Set([...possible, ...present])];
}

/** Gives every point a value for it, or takes it away from all: the server wants the same in each. */
export function setCompanion(points: readonly unknown[], key: string, value: number | undefined): unknown[] {
  return points.map((point) => {
    if (!isFields(point)) return point;
    const { with: before, ...rest } = point;
    const others = Object.entries(isFields(before) ? before : {}).filter(([other]) => other !== key);
    const along = Object.fromEntries(value === undefined ? others : [...others, [key, value]]);
    return Object.keys(along).length > 0 ? { ...rest, with: along } : rest;
  });
}

/** The line that goes through them, in a square of 100. Undefined when there is nothing to draw. */
export function curveOf(points: readonly unknown[], isStep: boolean, lasts: number | undefined): string | undefined {
  const known = points.flatMap((point) => (isFields(point) && typeof point.value === 'number' ? [{ at: timeOf(point), value: point.value }] : []));
  const last = known.at(-1);
  const end = Math.max(lasts ?? 0, last?.at ?? 0);
  if (!last || end === 0 || known.length < 2) return undefined;
  const values = known.map(({ value }) => value);
  const [low, high] = [Math.min(0, ...values), Math.max(...values)];
  const place = (at: number, value: number) =>
    `${((at / end) * 100).toFixed(1)},${(high === low ? 50 : 95 - ((value - low) / (high - low)) * 90).toFixed(1)}`;
  const line = known.flatMap(({ at, value }, index) => {
    const before = known[index - 1];
    return isStep && before ? [place(at, before.value), place(at, value)] : [place(at, value)];
  });
  return [...line, place(end, last.value)].join(' ');
}
