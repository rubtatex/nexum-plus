import type { JsonObject } from '@nexumplus/sdk';
import { isRecord } from './protocol.ts';

export type MenuItem = { id: number; title: string } & (
  | { type: 'range'; min: number; max: number; step: number; unit: string; default: number }
  | { type: 'choice'; choices: { id: number; name: string }[]; default: number }
);

export interface Pattern {
  /** Changes when scripts are added to the box: never keep it. */
  id: number;
  name: string;
  /** What its button does. Empty when it has none. */
  button: string;
  items: MenuItem[];
}

/** `Patterns` of a `PatternList`. */
export function parsePatternList(list: unknown): { id: number; name: string }[] {
  if (!Array.isArray(list)) return [];
  return (list as unknown[]).flatMap((item) =>
    isRecord(item) && Number.isInteger(item.Id) && isText(item.Name) ? [{ id: Number(item.Id), name: item.Name }] : [],
  );
}

/** From a `PatternDetail`. Menu items that make no sense are left out: the others still work. */
export function parseDetail({ ButtonA: button, MenuItems: items }: Record<string, unknown>): Pick<Pattern, 'button' | 'items'> {
  return {
    button: isText(button) ? button.trim() : '',
    items: Array.isArray(items) ? (items as unknown[]).flatMap((item) => parseItem(item) ?? []) : [],
  };
}

function parseItem(item: unknown): MenuItem | undefined {
  if (!isRecord(item) || !Number.isInteger(item.Id) || !isText(item.Title) || !Number.isInteger(item.Default)) {
    return undefined;
  }
  const base = { id: Number(item.Id), title: item.Title, default: Number(item.Default) };
  if (item.Type === 'MIN_MAX') {
    const { Min: min, Max: max, IncrementStep: step, UoM: unit } = item;
    if (typeof min !== 'number' || typeof max !== 'number' || min >= max) return undefined;
    return {
      ...base,
      type: 'range',
      min,
      max,
      step: typeof step === 'number' && step > 0 ? step : 1,
      unit: typeof unit === 'string' ? unit : '',
    };
  }
  if (item.Type === 'MULTI_CHOICE' && Array.isArray(item.Choices)) {
    const choices = parsePatternList(item.Choices);
    const isUnique = new Set(choices.map(({ id }) => id)).size === choices.length;
    return choices.length > 0 && isUnique ? { ...base, type: 'choice', choices } : undefined;
  }
  return undefined;
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** As the box says it, so that what is stored is read back by the same code. */
export function toJson(patterns: readonly Pattern[]): JsonObject[] {
  return patterns.map(({ id, name, button, items }) => ({
    Id: id,
    Name: name,
    ButtonA: button,
    MenuItems: items.map((item) => {
      const base = { Id: item.id, Title: item.title, Default: item.default };
      return item.type === 'range'
        ? { ...base, Type: 'MIN_MAX', Min: item.min, Max: item.max, IncrementStep: item.step, UoM: item.unit }
        : { ...base, Type: 'MULTI_CHOICE', Choices: item.choices.map((choice) => ({ Id: choice.id, Name: choice.name })) };
    }),
  }));
}

export function fromJson(stored: unknown): Pattern[] {
  if (!Array.isArray(stored)) return [];
  return (stored as unknown[]).flatMap((item) =>
    parsePatternList([item]).map((pattern) => ({ ...pattern, ...parseDetail(item as Record<string, unknown>) })),
  );
}
