import { COARSE_MS, FINE_MS, type Point, type ReadPoint } from './model.ts';

/** A stored point and how long its bucket lasts. */
export interface Stretch extends Point {
  widthMs: number;
}

interface Sum {
  lowest: number;
  highest: number;
  total: number;
  weight: number;
  last: number | null;
}

/**
 * Gathers points into buckets of `stepMs`, a multiple of what the points have. Nothing is stored while a value
 * stays: what is between two points is the last value of the first. `carried` is the value before `from`.
 * Buckets where nothing was known are left out.
 */
export function resample(
  stretches: Iterable<Stretch>,
  { from, to, stepMs, carried }: { from: number; to: number; stepMs: number; carried: number | null },
): Map<number, Sum> {
  const buckets = new Map<number, Sum>();
  const add = (at: number, lowest: number, highest: number, mean: number, last: number | null, durationMs: number) => {
    const start = floorTo(at, stepMs);
    const bucket = buckets.get(start);
    if (!bucket) {
      buckets.set(start, { lowest, highest, total: mean * durationMs, weight: durationMs, last });
      return;
    }
    bucket.lowest = Math.min(bucket.lowest, lowest);
    bucket.highest = Math.max(bucket.highest, highest);
    bucket.total += mean * durationMs;
    bucket.weight += durationMs;
    bucket.last = last;
  };

  let at = from;
  let value = carried;
  const holdUntil = (end: number) => {
    while (at < end) {
      const next = Math.min(end, floorTo(at, stepMs) + stepMs);
      if (value !== null) add(at, value, value, value, value, next - at);
      at = next;
    }
  };
  for (const { at: start, widthMs, lowest, highest, mean, last } of stretches) {
    if (start >= to) break;
    holdUntil(start);
    add(start, lowest, highest, mean, last, widthMs);
    // Two may overlap when the clock went back.
    at = Math.max(at, start + widthMs);
    value = last;
  }
  holdUntil(to);
  return buckets;
}

export const meanOf = ({ total, weight, lowest }: Sum): number => (weight > 0 ? tidyNumber(total / weight) : lowest);

/** Every bucket in order, with one empty point where a gap starts. */
export function toReadPoints(buckets: Map<number, Sum>, stepMs: number, from: number, to: number): ReadPoint[] {
  const points: ReadPoint[] = [];
  let isGap = false;
  for (let at = floorTo(from, stepMs); at < to; at += stepMs) {
    const bucket = buckets.get(at);
    if (bucket) {
      points.push({ at, lowest: bucket.lowest, highest: bucket.highest, mean: meanOf(bucket), last: bucket.last });
    } else if (!isGap) points.push({ at, lowest: null, highest: null, mean: null, last: null });
    isGap = !bucket;
  }
  return points;
}

/** The shortest step that gives no more than `count` buckets between two times. */
export function chooseStep(from: number, to: number, count: number, isFine: boolean): number {
  const unit = isFine ? FINE_MS : COARSE_MS;
  let step = Math.max(1, Math.ceil((to - from) / count / unit)) * unit;
  while (Math.ceil(to / step) - Math.floor(from / step) > count) step += unit;
  return step;
}

export const floorTo = (time: number, stepMs: number): number => Math.floor(time / stepMs) * stepMs;

/** Without the noise of additions. */
export const tidyNumber = (value: number): number => Number(value.toPrecision(9));
