import type { FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import type { Auth } from '../../access/accounts.ts';
import { requireAuth } from '../../access/guard.ts';
import { DAY } from '../../history/model.ts';
import type { ApiContext, App } from '../context.ts';
import { ApiError } from '../errors.ts';
import {
  EraseHistoryBody,
  ErasedSchema,
  HistorySettingsSchema,
  LogPageSchema,
  LogQuery,
  PointsQuerySchema,
  PointsSchema,
  SeriesQuery,
  SeriesSchema,
  UpdateHistorySettingsBody,
} from '../history-schemas.ts';
import { ErrorSchema } from '../schemas.ts';
import { toHistorySettings, toLogPage, toPoints, toSeries } from '../serialize.ts';

const LINES = { default: 50, max: 200 };
const POINTS = { default: 300, min: 10, max: 2_000 };

/** Whoever may read reads everything, whatever devices they are restricted to. */
export function registerHistoryRoutes(app: App, { history }: ApiContext): void {
  const tags = ['history'];
  const view = { access: 'history.view' } as const;
  const manage = { access: 'history.manage' } as const;
  const errors = { '4xx': ErrorSchema, '5xx': ErrorSchema };

  app.get(
    '/log',
    {
      config: view,
      schema: {
        tags,
        summary: 'Read the log, from the latest line',
        description:
          'Commands sent to devices, those that were refused, and the life of automations. Filters add up. What was recorded ' +
          'a moment ago is there, before it is in the file. The topic `log` gives the last lines as they come: subscribe first, ' +
          'then read a page, and put them together by `id`. Errors: `invalid_range` (400), `history_unavailable` (503).',
        querystring: LogQuery,
        response: { 200: LogPageSchema, ...errors },
      },
    },
    async ({ query }) => {
      const { limit, before, kind, outcome, from, to, ...ids } = query;
      const range = { from: toMs(from), to: toMs(to) };
      if ((range.from ?? -Infinity) > (range.to ?? Infinity)) throw invalidRange('from must not be after to');
      const count = limit === undefined ? LINES.default : Number(limit);
      if (count > LINES.max) throw invalidRange(`limit must be at most ${LINES.max}`);
      const page = await history.readLines({
        ...ids,
        ...range,
        limit: count,
        before: before === undefined ? undefined : Number(before),
        kinds: kind === undefined ? undefined : [kind].flat(),
        outcomes: outcome === undefined ? undefined : [outcome].flat(),
      });
      return toLogPage(page);
    },
  );

  app.get(
    '/history/series',
    {
      config: view,
      schema: {
        tags,
        summary: 'List the curves of a device',
        description:
          'Its attributes that are numbers, and its capabilities with a level, a position, a number or a switch. A device that ' +
          'was removed has none. Errors: `history_unavailable` (503).',
        querystring: SeriesQuery,
        response: { 200: Type.Array(SeriesSchema), ...errors },
      },
    },
    async ({ query }) => (await history.listSeries(query.device)).map(toSeries),
  );

  app.get(
    '/history/points',
    {
      config: view,
      schema: {
        tags,
        summary: 'Read a curve between two times',
        description:
          'Reduced to the number of points asked for. An attribute is only recorded while it is read: when someone looks at ' +
          'the device, when an automation needs it, or when the device says it by itself. Errors: `invalid_range` (400), ' +
          '`unknown_series` (404), `history_unavailable` (503).',
        querystring: PointsQuerySchema,
        response: { 200: PointsSchema, ...errors },
      },
    },
    async ({ query }) => {
      const { from: givenFrom, to: givenTo, points, ...series } = query;
      const to = toMs(givenTo) ?? history.now();
      const from = toMs(givenFrom) ?? to - DAY;
      if (from >= to) throw invalidRange('from must be before to');
      const count = points === undefined ? POINTS.default : Number(points);
      if (count < POINTS.min || count > POINTS.max) throw invalidRange(`points must be between ${POINTS.min} and ${POINTS.max}`);
      return toPoints(await history.readPoints(series, { from, to, count }));
    },
  );

  app.get(
    '/history/settings',
    {
      config: view,
      schema: {
        tags,
        summary: 'Tell what is recorded, for how long, and whether it works',
        response: { 200: HistorySettingsSchema, '4xx': ErrorSchema },
      },
    },
    async () => toHistorySettings(await history.readStatus()),
  );

  app.patch(
    '/history/settings',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Turn recording on or off, and choose how long to keep what is recorded',
        description:
          'Applies at once. Turning it off erases nothing, and what is there still ages. With fewer days, what is older is ' +
          'removed in the background.',
        body: UpdateHistorySettingsBody,
        response: { 200: HistorySettingsSchema, '4xx': ErrorSchema },
      },
    },
    async (request) => {
      requireReader(request);
      return toHistorySettings(await history.update(request.body));
    },
  );

  app.post(
    '/history/erase',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Erase the log and the history: everything, what came before a time, or what is about a device',
        description:
          'It cannot be undone. Answers once it is done, with what was removed. Recording goes on. Errors: `invalid_range` ' +
          '(400), `history_unavailable` (503).',
        body: EraseHistoryBody,
        response: { 200: ErasedSchema, ...errors },
      },
    },
    async (request) => {
      requireReader(request);
      const { body } = request;
      if ('device' in body) return history.erase({ what: 'device', device: body.device });
      if ('before' in body) return history.erase({ what: 'before', before: toMs(body.before) });
      return history.erase({ what: 'everything' });
    },
  );
}

/** Every answer tells something of what is recorded. */
function requireReader(request: FastifyRequest): Auth {
  const auth = requireAuth(request);
  if (!auth.permissions.has('history.view')) throw new ApiError(403, 'forbidden', 'Needs the permission history.view');
  return auth;
}

const invalidRange = (message: string) => new ApiError(400, 'invalid_range', message);

function toMs(time: string): number;
function toMs(time: string | undefined): number | undefined;
function toMs(time: string | undefined): number | undefined {
  if (time === undefined) return undefined;
  const ms = Date.parse(time);
  // A leap second is a valid time that cannot be read.
  if (Number.isNaN(ms)) throw invalidRange(`${time} is not a time`);
  return ms;
}
