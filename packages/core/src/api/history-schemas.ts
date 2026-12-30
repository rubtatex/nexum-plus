import { Type } from 'typebox';
import { KEPT_DAYS } from '../history/history.ts';
import { HISTORY_PROBLEMS, LINE_AUTHORS, LINE_KINDS, LINE_OUTCOMES } from '../history/model.ts';

const strict = { additionalProperties: false };
const Nullable = <T extends Parameters<typeof Type.Union>[0][number]>(type: T, description: string) => Type.Union([type, Type.Null()], { description });
const NullableText = (description: string) => Nullable(Type.String(), description);
const NullableNumber = (description: string) => Nullable(Type.Number(), description);
const Time = (description: string) => Type.String({ format: 'date-time', description });
const NullableTime = (description: string) => Nullable(Type.String({ format: 'date-time' }), description);
const Value = (description: string) => Type.Union([Type.Number(), Type.Boolean(), Type.String(), Type.Null()], { description });

/** Parameters of an address are texts. */
const Count = (digits: number, description: string) => Type.String({ pattern: `^[1-9][0-9]{0,${digits - 1}}$`, description });
const Id = Type.String({ minLength: 1, maxLength: 200 });
const Kind = Type.Enum([...LINE_KINDS]);
const Outcome = Type.Enum([...LINE_OUTCOMES]);
const repeated = { description: 'Can be repeated' };

export const LogQuery = Type.Object(
  {
    limit: Type.Optional(Count(3, 'How many lines at most: 1 to 200, 50 by default')),
    before: Type.Optional(Count(15, 'The `next` of the page before')),
    device: Type.Optional(Id),
    capability: Type.Optional(Id),
    account: Type.Optional(Id),
    token: Type.Optional(Id),
    automation: Type.Optional(Id),
    run: Type.Optional(Id),
    kind: Type.Optional(Type.Union([Kind, Type.Array(Kind, { minItems: 1, maxItems: LINE_KINDS.length })], repeated)),
    outcome: Type.Optional(Type.Union([Outcome, Type.Array(Outcome, { minItems: 1, maxItems: LINE_OUTCOMES.length })], repeated)),
    from: Type.Optional(Time('Lines that ended before are left out')),
    to: Type.Optional(Time('Lines that began after are left out')),
  },
  strict,
);

export const LogLineSchema = Type.Object({
  id: Type.Integer({ description: 'In the order things began' }),
  at: Time('When it began'),
  until: Time('When the last thing it gathers happened'),
  kind: Type.Enum([...LINE_KINDS], {
    description:
      '`command`, `pattern` (one was played), `pattern_end` (one was ended on purpose). `automation_started`, `automation_ended`, ' +
      '`automation_taken`: a command took a capability from it; `automation_given_back`. `not_kept`: `count` things were too ' +
      'many to be kept',
  }),
  growing: Type.Boolean({ description: 'Whether what follows may still be added to it. The topic `log` then tells' }),
  deviceId: NullableText('It may be gone'),
  deviceName: NullableText('Names are as they were. Null when there was no such device'),
  capability: NullableText('Its key'),
  capabilityName: NullableText('Its name, in English'),
  unit: NullableText('Of the values'),
  first: Value('The first value: as applied, or as asked when it was refused'),
  last: Value('The last one'),
  lowest: NullableNumber('Null when values are not numbers'),
  highest: NullableNumber('Same'),
  count: Type.Integer({ description: 'How many commands it gathers: those of one author on one capability, less than 5 seconds apart, over a minute at most' }),
  durationMs: NullableNumber('Of the last move, or of the last pattern'),
  limitedCount: Type.Integer({ description: 'How many were lowered to a ceiling' }),
  limitedBy: NullableText('Whose ceiling lowered the last of these, as in the answer to a command'),
  requested: Value('What that one asked for'),
  failedCount: Type.Integer({ description: 'How many were accepted and did not reach the device, or were refused by it' }),
  patternPoints: Nullable(Type.Integer(), 'How many points the last pattern has'),
  patternLoop: Nullable(Type.Boolean(), 'Whether it starts again'),
  patternWith: NullableText('The other capabilities it moves, separated by spaces'),
  by: Nullable(Type.Enum([...LINE_AUTHORS]), 'Who, or what, did it. Null when nobody did: an automation that came to its end'),
  accountId: NullableText('The account behind it: also that of the access token, or the one the automation acts for'),
  accountName: NullableText('Its name as it was'),
  tokenId: NullableText('The access token that was used, or the one the automation acts for'),
  tokenName: NullableText('Its name as it was'),
  byAutomationId: NullableText('The automation that did it'),
  byAutomationName: NullableText('Its name as it was'),
  trigger: NullableText('The trigger that did it, by its place in the automation: `/triggers/0`'),
  automationId: NullableText('The automation it is about, or whose command it is'),
  automationName: NullableText('Its name as it was'),
  run: NullableText('Which of its runs'),
  outcome: Nullable(
    Type.Enum([...LINE_OUTCOMES]),
    'Of a command: `accepted`; `limited`, at least one was lowered; `failed`, at least one did; `refused`, all of them. Of ' +
      '`automation_ended`: `completed`, `stopped`, `failed`, `restarted`, `general_stop`, `server_stopping`',
  ),
  code: NullableText('The error code of what was refused or failed. For an automation that was stopped by a change: `content_saved`, `automation_disabled`, `automation_deleted`'),
});

export const LogPageSchema = Type.Object({
  lines: Type.Array(LogLineSchema, { description: 'From the latest' }),
  next: Nullable(Type.Integer(), 'To give as `before` for the next page. Null when this is the last'),
});

const Source = Type.Enum(['attribute', 'capability']);

export const SeriesQuery = Type.Object({ device: Id }, strict);

const seriesFields = {
  device: Type.String(),
  source: Source,
  key: Type.String(),
  name: Type.String({ description: 'In English' }),
  kind: Type.String({ description: '`number` for an attribute; `level`, `position`, `number` or `toggle` for a capability. A toggle is 0 or 1' }),
  unit: NullableText('Of the values'),
  min: NullableNumber('Of its range, when there is one'),
  max: NullableNumber('Same'),
};

export const SeriesSchema = Type.Object({
  ...seriesFields,
  firstAt: Time('Of the first point'),
  lastAt: Time('Of the last change'),
});

export const PointsQuerySchema = Type.Object(
  {
    device: Id,
    source: Source,
    key: Id,
    from: Type.Optional(Time('24 hours before `to` by default')),
    to: Type.Optional(Time('Now by default')),
    points: Type.Optional(Count(4, 'How many points at most: 10 to 2000, 300 by default')),
  },
  strict,
);

export const PointsSchema = Type.Object({
  series: Type.Object(seriesFields),
  stepMs: Type.Integer({ description: 'How long each point lasts: a multiple of 10 seconds, or of 5 minutes when what is asked for is older than two days' }),
  points: Type.Array(
    Type.Object({
      at: Time('When it starts'),
      lowest: NullableNumber('During that time'),
      highest: NullableNumber('Same'),
      mean: NullableNumber('Same; each value counts for as long as it lasted'),
      last: NullableNumber('At the end of that time; null when nobody knew it any more'),
    }),
    { description: 'In order. One with nothing but `at` says that nobody knew the value from then to the next point' },
  ),
});

export const HistorySettingsSchema = Type.Object({
  recording: Type.Boolean(),
  days: Type.Enum([...KEPT_DAYS], { description: 'How long the log and the history are kept' }),
  problem: Nullable(
    Type.Enum([...HISTORY_PROBLEMS]),
    'Why nothing is recorded, although it should be. `damaged` and `newer_version`: the file cannot be used, and erasing everything makes ' +
      'a new one. `disk_full`, `not_writable`, `unavailable`: the server tries again each minute',
  ),
  bytes: NullableNumber('Size of the file. Null when nobody can tell'),
  maxBytes: Type.Integer({ description: 'Beyond that, the oldest goes first' }),
  oldestLineAt: NullableTime('Of the log'),
  oldestPointAt: NullableTime('Of the curves'),
});

export const UpdateHistorySettingsBody = Type.Object(
  { recording: Type.Optional(Type.Boolean()), days: Type.Optional(Type.Enum([...KEPT_DAYS])) },
  { ...strict, minProperties: 1 },
);

export const EraseHistoryBody = Type.Union(
  [
    Type.Object({ everything: Type.Literal(true) }, strict),
    Type.Object({ before: Type.String({ format: 'date-time' }) }, strict),
    Type.Object({ device: Id }, strict),
  ],
  { description: 'One of the three' },
);

export const ErasedSchema = Type.Object({
  lines: Type.Integer({ description: 'Of the log' }),
  points: Type.Integer({ description: 'Of the curves' }),
});
