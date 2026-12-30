import type { Scalar } from '../state/topic-state.ts';
import { parseTarget, parseTime, type Condition, type Day } from './content.ts';

export interface Surroundings {
  /** A live value of a device, under its key of the topic of the device. Null when nobody knows it. */
  read: (device: string, key: string) => Scalar;
  now: () => Date;
}

const DAYS: readonly Day[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const dayOf = (date: Date): Day => DAYS[date.getDay()]!;

/**
 * Whether a condition is met. Null when it depends on a value nobody knows, which is not a yes, and does not
 * become one with `not`: "not above 38" must not be true of a sensor that is silent.
 */
export function evaluate(condition: Condition, around: Surroundings): boolean | null {
  if ('all' in condition) return combine(condition.all, around, false);
  if ('any' in condition) return combine(condition.any, around, true);
  if ('not' in condition) {
    const met = evaluate(condition.not, around);
    return met === null ? null : !met;
  }
  if ('device' in condition) return (around.read(condition.device, 'available') === true) === (condition.is === 'available');
  if ('capability' in condition || 'attribute' in condition) return suits(condition, around.read(...sourceOf(condition)));

  const { after, before, days } = condition;
  const now = around.now();
  const minutes = now.getHours() * 60 + now.getMinutes();
  const [from, to] = [parseTime(after) ?? 0, parseTime(before) ?? 24 * 60];
  const isInside = from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
  return isInside && (days?.includes(dayOf(now)) ?? true);
}

/** The first answer that settles it wins; otherwise what is unknown stays so. */
function combine(conditions: readonly Condition[], around: Surroundings, settles: boolean): boolean | null {
  let result: boolean | null = !settles;
  for (const condition of conditions) {
    const met = evaluate(condition, around);
    if (met === settles) return settles;
    if (met === null) result = null;
  }
  return result;
}

/** Whether a value is the one, or between the bounds, that a condition or a trigger wants. */
export function suits({ is, above, below }: { is?: Scalar; above?: number; below?: number }, value: Scalar): boolean | null {
  if (value === null) return null;
  if (is !== undefined) return value === is;
  return typeof value === 'number' && value > (above ?? -Infinity) && value < (below ?? Infinity);
}

/** The device and the key of its topic. */
export function sourceOf(source: { capability: string } | { attribute: string }): [string, string] {
  const kind = 'capability' in source ? 'capability' : 'attribute';
  const { device, key } = parseTarget('capability' in source ? source.capability : source.attribute)!;
  return [device, `${kind}.${key}`];
}

/** Whether it may come true just because time goes by. */
export function dependsOnTime(condition: Condition): boolean {
  if ('all' in condition) return condition.all.some(dependsOnTime);
  if ('any' in condition) return condition.any.some(dependsOnTime);
  if ('not' in condition) return dependsOnTime(condition.not);
  return 'after' in condition || 'before' in condition || 'days' in condition;
}
