import { Type } from 'typebox';
import { BLUEPRINT_KINDS } from '../automations/validate.ts';
import { INPUT_TYPES } from '../blueprints/inputs.ts';
import { ATTRIBUTE_KINDS, CAPABILITY_KINDS } from '../blueprints/kinds.ts';
import { AUTOMATION_LIMITS, BLUEPRINT_LIMITS } from './limits.ts';
import { ProblemSchema } from './schemas.ts';

const strict = { additionalProperties: false };
const nullable = <Schema extends Type.TSchema>(schema: Schema, description?: string) =>
  Type.Union([schema, Type.Null()], description === undefined ? {} : { description });

const Text = Type.String({ maxLength: AUTOMATION_LIMITS.textBytes, description: 'YAML. Kept as it is, comments included' });
const Address = Type.String({
  minLength: 1,
  maxLength: BLUEPRINT_LIMITS.addressLength,
  description: 'On GitHub only: `https://github.com/<owner>/<name>/blob/<branch>/<path>`, its `raw.githubusercontent.com` form, or `https://gist.github.com/<user>/<id>`',
});
const Hash = Type.String({ pattern: '^[0-9a-f]{64}$', description: 'SHA-256 of the text, in hexadecimal' });
const Revision = Type.String({ minLength: 1, maxLength: 64, description: 'The one the caller read' });
const Value = Type.Union([Type.String(), Type.Number(), Type.Boolean()]);

const InputSchema = Type.Object({
  key: Type.String(),
  name: Type.String(),
  description: Type.Optional(Type.String()),
  type: Type.Enum([...INPUT_TYPES]),
  default: Type.Optional(Value),
  integration: Type.Optional(Type.String({ description: 'Of a device: only those of this integration' })),
  has: Type.Optional(Type.Enum([...CAPABILITY_KINDS], { description: 'Of a device: only those with a capability of this kind' })),
  kinds: Type.Optional(Type.Array(Type.Enum([...new Set([...CAPABILITY_KINDS, ...ATTRIBUTE_KINDS])]), { description: 'Of a capability or an attribute: only these' })),
  unit: Type.Optional(Type.String()),
  min: Type.Optional(Type.Number()),
  max: Type.Optional(Type.Number()),
  step: Type.Optional(Type.Number()),
  shortest: Type.Optional(Type.String({ description: 'Of a duration, such as `10s`' })),
  longest: Type.Optional(Type.String()),
  maxLength: Type.Optional(Type.Integer()),
  options: Type.Optional(Type.Array(Type.Object({ value: Value, label: Type.String() }))),
  drives: Type.Optional(Type.Boolean({ description: 'Of a capability: it is written to, not only looked at' })),
});

const HeadSchema = Type.Object(
  {
    kind: Type.Enum([...BLUEPRINT_KINDS], { description: '`automation`: a whole one. `actions`: a block to put among the actions of any' }),
    name: Type.String(),
    description: nullable(Type.String()),
    author: nullable(Type.String()),
    inputs: Type.Array(InputSchema),
  },
  { description: 'What it says of itself. Written by whoever made it: plain texts, never to be shown as anything else' },
);

export const BlueprintSchema = Type.Object({
  id: Type.String({ description: 'Never changes' }),
  ...HeadSchema.properties,
  source: nullable(Type.String(), 'The address it came from; null when it was written or pasted here'),
  hash: Hash,
  revision: Type.String({ description: 'Changes each time it is saved' }),
  valid: Type.Boolean({ description: 'False when this version of the server no longer reads it' }),
  savedBy: Type.Object({ name: Type.String(), token: nullable(Type.String(), 'Name of the access token it was saved with') }),
  savedAt: Type.String({ format: 'date-time' }),
  automations: Type.Array(Type.Object({ id: Type.String(), name: Type.String() }), { description: 'Those that use it' }),
});

export const BlueprintDetailsSchema = Type.Object({ ...BlueprintSchema.properties, text: Type.String(), problems: Type.Array(ProblemSchema) });

export const BlueprintPreviewBody = Type.Object({ text: Type.Optional(Text), address: Type.Optional(Address) }, { ...strict, description: 'One of the two' });
export const BlueprintPreviewSchema = Type.Object({
  text: Type.String(),
  source: nullable(Type.String()),
  hash: Hash,
  valid: Type.Boolean({ description: 'Whether it could be kept' }),
  problems: Type.Array(ProblemSchema),
  blueprint: nullable(HeadSchema, 'Null when it cannot be read'),
});

export const BlueprintParams = Type.Object({ id: Type.String({ minLength: 1, maxLength: 80 }) }, strict);
export const CreateBlueprintBody = Type.Object({ text: Text }, strict);
export const ImportBlueprintBody = Type.Object({ address: Address, hash: Hash }, strict);

export const BlueprintCompareBody = Type.Object({ text: Type.Optional(Text) }, strict);
export const BlueprintChangesSchema = Type.Object({
  revision: Type.String({ description: 'Of the one there is' }),
  hash: Hash,
  text: Type.String({ description: 'The other one' }),
  same: Type.Boolean({ description: 'Nothing changed' }),
  valid: Type.Boolean({ description: 'Whether it could take its place' }),
  problems: Type.Array(ProblemSchema),
  blueprint: nullable(HeadSchema),
  inputs: Type.Object({ added: Type.Array(Type.String()), removed: Type.Array(Type.String()), changed: Type.Array(Type.String()) }, { description: 'By their keys' }),
  automations: Type.Array(
    Type.Object({
      id: Type.String(),
      name: Type.String(),
      running: Type.Boolean({ description: 'It would be stopped' }),
      changesOwner: Type.Boolean({ description: 'It would no longer have the rights it has, but those of the caller' }),
      valid: Type.Boolean({ description: 'False: it would be kept, and not start until someone corrects it' }),
      problems: Type.Array(ProblemSchema),
    }),
    { description: 'Those that use it' },
  ),
});

export const UpdateBlueprintBody = Type.Object(
  { revision: Revision, text: Type.Optional(Text), hash: Type.Optional(Hash) },
  { ...strict, description: 'With `text`, that one. With `hash`, what is now at its address, if it is still what was shown' },
);

export const DeleteBlueprintQuery = Type.Object(
  { automations: Type.Optional(Type.Enum(['detach'], { description: 'Detaches those that use it first' })) },
  strict,
);
