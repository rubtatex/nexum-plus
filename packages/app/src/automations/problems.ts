import type { Problem } from '@nexumplus/core/api-types';

/**
 * Where to say a problem: the closest to it among the places on screen. A field that is not shown leaves it to
 * the action that has it, and so on up to the whole, whose place is the empty path. So none is ever lost.
 */
export function placeOf(path: string, isShown: (place: string) => boolean): string {
  let place = path;
  while (place !== '' && !isShown(place)) place = place.slice(0, place.lastIndexOf('/'));
  return place;
}

/** Errors before warnings. */
export function byPlace(problems: readonly Problem[], isShown: (place: string) => boolean): Map<string, Problem[]> {
  const places = new Map<string, Problem[]>();
  const sorted = [...problems].sort((a, b) => Number(a.severity === 'warning') - Number(b.severity === 'warning'));
  for (const problem of sorted) {
    const place = placeOf(problem.path, isShown);
    places.set(place, [...(places.get(place) ?? []), problem]);
  }
  return places;
}

/** By line of the text. Those without one, or beyond the end, are at 0. */
export function byLine(problems: readonly Problem[], lines: number): Map<number, Problem[]> {
  const found = new Map<number, Problem[]>();
  for (const problem of problems) {
    const line = problem.line !== null && problem.line <= lines ? problem.line : 0;
    found.set(line, [...(found.get(line) ?? []), problem]);
  }
  return found;
}

export const hasErrors = (problems: readonly Problem[]): boolean => problems.some(({ severity }) => severity === 'error');

/** The trigger, condition, action or branch that has to be opened to see a place. */
export function itemOf(path: string): string | undefined {
  const root = /^\/(?:triggers|conditions)\/\d+/.exec(path);
  if (root) return root[0];
  let item: string | undefined;
  let rest = path;
  let at = '';
  for (;;) {
    const step = /^\/(?:actions|else)\/\d+/.exec(rest);
    if (!step) return item;
    at += step[0];
    item = at;
    rest = rest.slice(step[0].length);
    const branch = /^\/(?:choose|pick|together)\/\d+/.exec(rest);
    if (branch) {
      at += branch[0];
      item = at;
      rest = rest.slice(branch[0].length);
    }
  }
}
