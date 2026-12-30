import { Type } from 'typebox';
import { ScalarSchema } from './device-schemas.ts';

const strict = { additionalProperties: false };

const Id = Type.String({ minLength: 1, maxLength: 64 });
const NullableText = Type.Union([Type.String(), Type.Null()]);

export const IntegrationSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  description: NullableText,
  version: Type.String(),
  official: Type.Boolean(),
  enabled: Type.Boolean(),
  error: Type.Union([Type.String(), Type.Null()], { description: 'Why its code could not be loaded' }),
  entries: Type.Integer({ description: 'How many entries it has' }),
});

export const UpdateIntegrationBody = Type.Object({ enabled: Type.Boolean() }, strict);

export const EntrySchema = Type.Object({
  id: Type.String(),
  integration: Type.String(),
  title: Type.String(),
  status: Type.Enum(['disabled', 'setting_up', 'ready', 'failed']),
  error: Type.Union([Type.String(), Type.Null()], { description: 'Why it could not be set up' }),
  errorCode: Type.Union([Type.String(), Type.Null()], {
    description: 'What went wrong with a port or a link, such as `port_in_use`; null for anything else',
  }),
  devices: Type.Array(Type.String(), { description: 'Device ids; empty while the integration is disabled' }),
  createdAt: Type.String({ format: 'date-time' }),
});

export const TranslationParams = Type.Object({ language: Type.String({ pattern: '^[a-z]{2}$' }) }, strict);

export const TranslationsSchema = Type.Record(Type.String(), Type.Record(Type.String(), Type.String()), {
  description: 'By integration id, then by English text',
});

// --- Config flows

const fieldBase = {
  key: Type.String({ minLength: 1, maxLength: 64 }),
  label: Type.String(),
  description: Type.Optional(Type.String()),
  required: Type.Optional(Type.Boolean({ description: 'True when absent' })),
};

export const FormFieldSchema = Type.Union([
  Type.Object(
    {
      ...fieldBase,
      type: Type.Literal('text'),
      default: Type.Optional(Type.String()),
      minLength: Type.Optional(Type.Integer()),
      maxLength: Type.Optional(Type.Integer()),
      pattern: Type.Optional(Type.String()),
    },
    strict,
  ),
  Type.Object(
    { ...fieldBase, type: Type.Literal('password'), maxLength: Type.Optional(Type.Integer()) },
    strict,
  ),
  Type.Object(
    {
      ...fieldBase,
      type: Type.Literal('number'),
      default: Type.Optional(Type.Number()),
      min: Type.Optional(Type.Number()),
      max: Type.Optional(Type.Number()),
      step: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
      unit: Type.Optional(Type.String()),
    },
    strict,
  ),
  Type.Object({ ...fieldBase, type: Type.Literal('boolean'), default: Type.Optional(Type.Boolean()) }, strict),
  Type.Object(
    {
      ...fieldBase,
      type: Type.Literal('choice'),
      default: Type.Optional(Type.String()),
      options: Type.Array(Type.Object({ value: Type.String(), label: Type.String() }, strict)),
    },
    strict,
  ),
]);

const FormErrorSchema = Type.Object(
  {
    field: Type.Optional(Type.String({ description: 'Absent when it concerns the whole form' })),
    code: Type.String(),
    message: Type.String(),
  },
  strict,
);

const formProperties = {
  type: Type.Literal('form'),
  step: Type.String(),
  title: Type.String(),
  description: Type.Optional(Type.String()),
  fields: Type.Array(FormFieldSchema, { maxItems: 64 }),
};

/** What the code of an integration may return from a step. */
export const FlowResultSchema = Type.Union([
  Type.Object({ ...formProperties, errors: Type.Optional(Type.Array(FormErrorSchema)) }, strict),
  Type.Object(
    {
      type: Type.Literal('create'),
      title: Type.String({ minLength: 1, maxLength: 128 }),
      data: Type.Record(Type.String(), Type.Unknown()),
      uniqueId: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
      discovered: Type.Optional(
        Type.Array(Type.Object({ source: Type.String(), key: Type.String() }), { maxItems: 256 }),
      ),
    },
    strict,
  ),
  Type.Object({ type: Type.Literal('abort'), reason: Type.String(), message: Type.String() }, strict),
]);

const flowBase = { id: Type.String(), integration: Type.String() };

export const FlowSchema = Type.Union(
  [
    Type.Object({ ...flowBase, ...formProperties, errors: Type.Array(FormErrorSchema) }),
    Type.Object({ ...flowBase, type: Type.Literal('created'), entry: EntrySchema }),
    Type.Object({ ...flowBase, type: Type.Literal('aborted'), reason: Type.String(), message: Type.String() }),
  ],
  {
    description:
      'form: a step to fill, with what was wrong in the previous attempt; created and aborted: the flow is over',
  },
);

export const StartFlowBody = Type.Object(
  {
    integration: Id,
    discovered: Type.Optional(Type.String({ maxLength: 128, description: 'Id of a discovered item' })),
  },
  strict,
);

export const SubmitFlowBody = Type.Object(
  {
    step: Type.String({ maxLength: 64, description: 'The step being answered' }),
    values: Type.Record(Type.String(), ScalarSchema, { description: 'By field key' }),
  },
  strict,
);

// --- Discovery

export const DiscoverySchema = Type.Object({
  scanning: Type.Boolean({ description: 'True while someone subscribes to the topic `discovery`' }),
  items: Type.Array(
    Type.Object({
      id: Type.String(),
      source: Type.String(),
      name: Type.String(),
      status: Type.Enum(['new', 'configured', 'ignored']),
      present: Type.Boolean({ description: 'False for an ignored item that the last scan did not find' }),
      claims: Type.Array(
        Type.Object({ integration: Type.String(), name: Type.String(), enabled: Type.Boolean() }),
        { description: 'Integrations that support it, enabled or not' },
      ),
    }),
  ),
});

export const DiscoveryParams = Type.Object({ id: Type.String({ minLength: 1, maxLength: 128 }) }, strict);

export const UpdateDiscoveryBody = Type.Object({ ignored: Type.Boolean() }, strict);
