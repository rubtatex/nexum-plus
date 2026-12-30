import { isRange, type Action, type Condition, type Range } from './content.ts';

export interface Pass {
  /** From 1. */
  pass?: number | undefined;
  /** Undefined when nobody knows. */
  passes?: number | undefined;
}

/** An action whose values are all decided, or a question to answer before anyone knows what comes next. */
export type Step = Pass & { path: string } & (
    | { type: 'action'; action: Action; /** What was drawn for it, under the keys of the action. */ drawn: Record<string, number> }
    | { type: 'decision'; condition: Condition }
  );

export interface Draws {
  /** A number between two bounds that suits the target. */
  value: (target: string, range: Range<number>) => number;
  duration: (range: Range<string>) => number;
  /** From 0 to 1, 1 excluded. */
  chance: () => number;
}

/**
 * Goes through actions, one step at a time. Asking for a step draws what it needs, so that it can be shown
 * before its turn comes. The answer to a decision is what `next` is given.
 */
export function* walk(actions: readonly Action[], path: string, draws: Draws, around: Pass = {}): Generator<Step, undefined, boolean | undefined> {
  for (const [index, action] of actions.entries()) {
    const at = `${path}/${index}`;
    if ('repeat' in action) {
      const { repeat, until } = action;
      const { between: [low, high] } = isRange<number>(repeat) ? repeat : { between: [repeat, repeat] };
      const times = typeof low === 'number' ? low + Math.floor(draws.chance() * (Number(high) - low + 1)) : Infinity;
      for (let pass = 1; pass <= times; pass += 1) {
        const inside = { pass, passes: times === Infinity ? undefined : times };
        yield* walk(action.actions, `${at}/actions`, draws, inside);
        if (until && pass < times && (yield { type: 'decision', condition: until, path: `${at}/until`, ...inside })) break;
      }
    } else if ('choose' in action) {
      let isChosen = false;
      for (const [branch, { if: condition, actions: chosen }] of action.choose.entries()) {
        if (!(yield { type: 'decision', condition, path: `${at}/choose/${branch}/if`, ...around })) continue;
        isChosen = true;
        yield* walk(chosen, `${at}/choose/${branch}/actions`, draws, around);
        break;
      }
      if (!isChosen && action.else) yield* walk(action.else, `${at}/else`, draws, around);
    } else if ('pick' in action) {
      const weights = action.pick.map(({ weight = 1 }) => weight);
      let left = draws.chance() * weights.reduce((sum, weight) => sum + weight, 0);
      let branch = weights.findIndex((weight) => (left -= weight) < 0);
      // Rounding may leave a hair.
      if (branch === -1) branch = weights.length - 1;
      yield* walk(action.pick[branch]!.actions, `${at}/pick/${branch}/actions`, draws, around);
    } else {
      yield { type: 'action', action, path: at, drawn: draw(action, draws), ...around };
    }
  }
  return undefined;
}

function draw(action: Action, draws: Draws): Record<string, number> {
  const drawn: Record<string, number> = {};
  for (const [key, value] of Object.entries(action)) {
    if (!isRange(value)) continue;
    drawn[key] = key === 'to' && 'set' in action ? draws.value(action.set, value as Range<number>) : draws.duration(value as Range<string>);
  }
  return drawn;
}
