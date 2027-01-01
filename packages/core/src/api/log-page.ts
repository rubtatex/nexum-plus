import type { History } from '../history/history.ts';
import type { LineFilter } from '../history/model.ts';
import { ApiError } from './errors.ts';
import { toLogPage } from './serialize.ts';
import type { LogPage } from './types.ts';

export const LOG_LINES = { default: 50, max: 200 };

/** With times as clients write them. */
export interface LogRequest extends Omit<LineFilter, 'limit' | 'from' | 'to'> {
  limit?: number | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

/** A page of the log, for every way of asking for one. */
export async function readLogPage(history: History, { limit = LOG_LINES.default, from, to, ...filter }: LogRequest): Promise<LogPage> {
  const range = { from: toMs(from), to: toMs(to) };
  if ((range.from ?? -Infinity) > (range.to ?? Infinity)) throw invalidRange('from must not be after to');
  if (limit > LOG_LINES.max) throw invalidRange(`limit must be at most ${LOG_LINES.max}`);
  return toLogPage(await history.readLines({ ...filter, ...range, limit }));
}

export const invalidRange = (message: string) => new ApiError(400, 'invalid_range', message);

export function toMs(time: string): number;
export function toMs(time: string | undefined): number | undefined;
export function toMs(time: string | undefined): number | undefined {
  if (time === undefined) return undefined;
  const ms = Date.parse(time);
  // A leap second is a valid time that cannot be read.
  if (Number.isNaN(ms)) throw invalidRange(`${time} is not a time`);
  return ms;
}
