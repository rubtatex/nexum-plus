/**
 * The JSON value `next`, made of the parts of `previous` that are the same: `===` then tells what changed. The
 * result never holds anything of `next` itself, which may be a live object of the page.
 */
export function share<T>(previous: unknown, next: T): T {
  if (typeof next !== 'object' || next === null) return next;
  if (Array.isArray(next)) {
    const before: readonly unknown[] = Array.isArray(previous) ? previous : [];
    const items = next.map((item: unknown, index) => share(before[index], item));
    const isSame = Array.isArray(previous) && before.length === items.length && items.every((item, i) => item === before[i]);
    return (isSame ? previous : items) as T;
  }
  const isObject = typeof previous === 'object' && previous !== null && !Array.isArray(previous);
  const before = (isObject ? previous : {}) as Record<string, unknown>;
  const copy = Object.fromEntries(Object.entries(next).map(([key, value]) => [key, share(before[key], value as unknown)]));
  const keys = Object.keys(copy);
  const isSame =
    isObject &&
    Object.keys(before).length === keys.length &&
    keys.every((key) => Object.hasOwn(before, key) && copy[key] === before[key]);
  return (isSame ? previous : copy) as T;
}
