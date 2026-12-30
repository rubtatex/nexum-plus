import type { HistoryPoints, HistorySeries } from '@nexumplus/core/api-types';

export type ReadPoint = HistoryPoints['points'][number];
/** One whose value is known, with its times in milliseconds. */
export interface KnownPoint {
  start: number;
  end: number;
  lowest: number;
  highest: number;
  mean: number;
  last: number | null;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const CURVE_PERIODS = { '1h': HOUR, '24h': 24 * HOUR, '7d': 7 * 24 * HOUR, '30d': 30 * 24 * HOUR } as const;
export type CurvePeriod = keyof typeof CURVE_PERIODS;

/** One every two pixels, in round numbers so that a few pixels more ask for nothing. */
export const pointsFor = (width: number): number => Math.min(2_000, Math.max(100, Math.ceil(width / 200) * 100));

/** Cut where nobody knew the value. What is outside the period is cut off. */
export function toSegments(points: readonly ReadPoint[], stepMs: number, from: number, to: number): KnownPoint[][] {
  const segments: KnownPoint[][] = [];
  let segment: KnownPoint[] | undefined;
  for (const { at, lowest, highest, mean, last } of points) {
    const start = Date.parse(at);
    const end = Math.min(to, start + stepMs);
    if (lowest === null || highest === null || mean === null || end <= from || start >= to) {
      segment = undefined;
      continue;
    }
    // The server says where a gap begins. Should it not, nothing is drawn over what is missing either.
    if (segment && start > segment.at(-1)!.end) segment = undefined;
    if (!segment) segments.push((segment = []));
    segment.push({ start: Math.max(from, start), end, lowest, highest, mean, last });
  }
  return segments;
}

export interface Scale {
  min: number;
  max: number;
  ticks: number[];
}

/** The range of what is measured when it has one, otherwise what was measured, with round numbers. */
export function toScale({ kind, min, max }: Pick<HistorySeries, 'kind' | 'min' | 'max'>, segments: readonly KnownPoint[][]): Scale {
  if (kind === 'toggle') return { min: 0, max: 1, ticks: [0, 1] };
  let low = min ?? Infinity;
  let high = max ?? -Infinity;
  for (const segment of segments) {
    for (const { lowest, highest } of segment) {
      low = Math.min(low, lowest);
      high = Math.max(high, highest);
    }
  }
  if (low > high) [low, high] = [0, 1];
  if (low === high) [low, high] = [low - 1, high + 1];
  const step = roundStep((high - low) / 4);
  const isRange = min !== null && max !== null && low === min && high === max;
  const bottom = isRange ? low : Math.floor(low / step) * step;
  const top = isRange ? high : Math.ceil(high / step) * step;
  const ticks: number[] = [];
  for (let count = Math.ceil(bottom / step - 1e-9); count * step <= top + step * 1e-9; count += 1) ticks.push(Number((count * step).toPrecision(12)));
  return { min: bottom, max: top, ticks };
}

/** 1, 2, 2.5 or 5, times a power of ten. */
function roundStep(wanted: number): number {
  const power = 10 ** Math.floor(Math.log10(wanted));
  return ([1, 2, 2.5, 5].find((round) => round * power >= wanted * 0.999) ?? 10) * power;
}

export interface Tick {
  at: number;
  /** The start of a day: its date says more than its hour. */
  isDay: boolean;
}

const STEPS = [5, 10, 15, 30, 60, 120, 180, 360, 720].map((minutes) => minutes * MINUTE);
const DAY_STEPS = [1, 2, 3, 5, 7, 10, 15];

/** Round times where the browser is, no more than `most`. */
export function toTicks(from: number, to: number, most: number): Tick[] {
  const count = Math.max(1, most);
  const ticks: Tick[] = [];
  const midnight = new Date(new Date(from).setHours(0, 0, 0, 0));
  const step = STEPS.find((size) => (to - from) / size <= count);
  const isMidnight = (date: Date) => date.getHours() === 0 && date.getMinutes() === 0;
  const minutes = step === undefined ? 0 : step / MINUTE;
  const days = step === undefined ? (DAY_STEPS.find((size) => (to - from) / (size * 24 * HOUR) <= count) ?? 30) : 0;
  // By the calendar, so that hours stay round when the clocks change.
  for (let index = 0; index < 1_000; index += 1) {
    const date = new Date(midnight);
    if (days > 0) date.setDate(date.getDate() + index * days);
    else date.setMinutes(index * minutes);
    const at = date.getTime();
    if (at > to) break;
    if (at >= from && ticks.at(-1)?.at !== at) ticks.push({ at, isDay: isMidnight(date) });
  }
  return ticks;
}

export interface Frame {
  from: number;
  to: number;
  scale: Scale;
  width: number;
  height: number;
}

export const xOf = (at: number, { from, to, width }: Frame): number => ((at - from) / (to - from)) * width;
export const yOf = (value: number, { scale: { min, max }, height }: Frame): number => (1 - (value - min) / (max - min)) * height;

const round = (value: number) => Math.round(value * 10) / 10;

export interface Drawn {
  /** The mean. */
  line: string;
  /** From the lowest to the highest. */
  band: string;
}

/**
 * Each segment goes from the start of its first point to the end of its last, so that a single one is seen too.
 * `isStepped` for what goes from one value to another without anything in between.
 */
export function drawCurve(segments: readonly KnownPoint[][], frame: Frame, isStepped: boolean): Drawn {
  const line: string[] = [];
  const band: string[] = [];
  for (const segment of segments) {
    const trace = (pick: (point: KnownPoint) => number): string[] => {
      const places: string[] = [];
      const add = (at: number, value: number) => places.push(`${round(xOf(at, frame))} ${round(yOf(value, frame))}`);
      segment.forEach((point, index) => {
        const value = pick(point);
        if (isStepped || index === 0) add(point.start, value);
        if (!isStepped) add((point.start + point.end) / 2, value);
        if (isStepped || index === segment.length - 1) add(point.end, value);
      });
      return places;
    };
    line.push(`M${trace(({ mean }) => mean).join('L')}`);
    band.push(`M${[...trace(({ highest }) => highest), ...trace(({ lowest }) => lowest).reverse()].join('L')}Z`);
  }
  return { line: line.join(''), band: band.join('') };
}

/** The point that lasts at that time. Undefined in a gap. */
export function pointAt(points: readonly KnownPoint[], at: number): KnownPoint | undefined {
  let [low, high] = [0, points.length - 1];
  while (low <= high) {
    const middle = (low + high) >> 1;
    const point = points[middle]!;
    if (at < point.start) high = middle - 1;
    else if (at >= point.end) low = middle + 1;
    else return point;
  }
  return undefined;
}

export interface Summary {
  lowest: number;
  highest: number;
  /** The last one that was known. */
  last: number;
}

export function summaryOf(points: readonly KnownPoint[]): Summary | undefined {
  const end = points.at(-1);
  if (!end) return undefined;
  let { lowest, highest } = end;
  for (const point of points) {
    lowest = Math.min(lowest, point.lowest);
    highest = Math.max(highest, point.highest);
  }
  return { lowest, highest, last: end.last ?? end.mean };
}
