import type { Attribute, Capability } from '@nexumplus/core/api-types';
import { isNumeric, restOf } from '../devices/capabilities.ts';
import { isRange } from './content.ts';

/** What a value is given to, or compared with. */
export type Source = Capability | Attribute;

/** Whether numbers can be compared or drawn. */
export const isNumber = (source: Source | undefined, value: unknown): boolean =>
  source ? ['level', 'position', 'number'].includes(source.kind) : typeof value === 'number' || isRange(value);

const suits = (source: Source, value: unknown): boolean => {
  if (isNumber(source, value)) return typeof value === 'number' || isRange(value);
  if (source.kind === 'choice') return source.options.some((option) => option.value === value);
  return typeof value === (source.kind === 'text' ? 'string' : 'boolean');
};

/** Keeps a value that suits what it is now for; otherwise the one that does the least. */
export function fit(source: Source | undefined, value: unknown): unknown {
  if (!source || suits(source, value)) return value;
  const safe = 'safeValue' in source ? source.safeValue : null;
  if (safe !== null) return safe;
  if (source.kind === 'choice') return source.options[0]?.value ?? '';
  if (isNumber(source, value)) return 'role' in source && isNumeric(source as Capability) ? restOf(source as never) : 0;
  return source.kind === 'text' ? '' : false;
}
