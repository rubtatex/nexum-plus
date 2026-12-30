import type { LogLine } from '@nexumplus/core/api-types';
import type { LocationQuery, LocationQueryRaw } from 'vue-router';
import type { LogRequest } from '../api/client.ts';

export const KINDS = {
  commands: ['command', 'pattern', 'pattern_end', 'not_kept'],
  automations: ['automation_started', 'automation_ended', 'automation_taken', 'automation_given_back', 'not_kept'],
} as const satisfies Record<string, readonly LogLine['kind'][]>;
export type KindChoice = keyof typeof KINDS;

export const OUTCOMES = ['refused', 'limited', 'failed'] as const;
export type OutcomeChoice = (typeof OUTCOMES)[number];

const HOUR = 3_600_000;
const LENGTHS = { '24h': 24 * HOUR, '7d': 7 * 24 * HOUR, '30d': 30 * 24 * HOUR } as const;
export const PERIODS = ['today', '24h', '7d', '30d', 'custom'] as const;
export type Period = (typeof PERIODS)[number];

/** What is chosen on the page of the log, which the address holds. */
export interface LogFilter {
  device?: string;
  capability?: string;
  account?: string;
  token?: string;
  automation?: string;
  kind?: KindChoice;
  outcomes?: OutcomeChoice[];
  period?: Period;
  /** Only with `custom`. */
  from?: string;
  to?: string;
}

const NAMES = ['device', 'capability', 'account', 'token', 'automation'] as const;

/** Whatever the address holds: what means nothing is left out. */
export function readFilter(query: LocationQuery): LogFilter {
  const all = (name: string) => [query[name]].flat().filter((value): value is string => typeof value === 'string' && value !== '');
  const one = (name: string) => all(name)[0];
  const time = (name: string) => {
    const ms = Date.parse(one(name) ?? '');
    return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
  };
  const filter: LogFilter = {};
  for (const name of NAMES) {
    const value = one(name);
    if (value !== undefined && value.length <= 200) filter[name] = value;
  }
  // The same key means something else on another device.
  if (filter.device === undefined) delete filter.capability;
  const kind = one('kind');
  if (kind === 'commands' || kind === 'automations') filter.kind = kind;
  const outcomes = OUTCOMES.filter((outcome) => all('outcome').includes(outcome));
  if (outcomes.length > 0) filter.outcomes = outcomes;
  const [from, to] = [time('from'), time('to')];
  const period = PERIODS.find((known) => known === one('period')) ?? (from ?? to ? 'custom' : undefined);
  if (period) filter.period = period;
  if (period === 'custom') Object.assign(filter, { ...(from && { from }), ...(to && { to }) });
  return filter;
}

export function writeFilter({ outcomes, ...filter }: LogFilter): LocationQueryRaw {
  return { ...filter, ...(outcomes && outcomes.length > 0 && { outcome: outcomes }) };
}

/** How many choices narrow the log. */
export function countFilters({ outcomes = [], ...filter }: LogFilter): number {
  return ([...NAMES, 'kind', 'period'] as const).filter((name) => filter[name] !== undefined).length + (outcomes.length > 0 ? 1 : 0);
}

/** `now` is the time of the server. A day begins where the browser is. */
export function toRequest({ kind, outcomes, period, from, to, ...ids }: LogFilter, now: number): LogRequest {
  const request: LogRequest = { ...ids };
  if (kind) request.kind = KINDS[kind];
  if (outcomes && outcomes.length > 0) request.outcome = outcomes;
  if (period === 'custom') Object.assign(request, { ...(from && { from }), ...(to && { to }) });
  else if (period === 'today') request.from = new Date(new Date(now).setHours(0, 0, 0, 0)).toISOString();
  else if (period) request.from = new Date(now - LENGTHS[period]).toISOString();
  return request;
}

/** The same conditions as the server, for the lines of the topic. */
export function isWanted(line: LogLine, { device, capability, account, token, automation, kind, outcome, from, to }: LogRequest): boolean {
  return (
    (device === undefined || line.deviceId === device) &&
    (capability === undefined || line.capability === capability) &&
    (account === undefined || line.accountId === account) &&
    (token === undefined || line.tokenId === token) &&
    (automation === undefined || line.automationId === automation) &&
    (kind === undefined || kind.includes(line.kind)) &&
    (outcome === undefined || (line.outcome !== null && outcome.includes(line.outcome))) &&
    (from === undefined || Date.parse(line.until) >= Date.parse(from)) &&
    (to === undefined || Date.parse(line.at) <= Date.parse(to))
  );
}
