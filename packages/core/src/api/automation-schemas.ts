import { Type } from 'typebox';
import type { AutomationContent } from '../automations/content.ts';
import { AUTOMATION_LIMITS } from './limits.ts';
import { ProblemSchema } from './schemas.ts';

const strict = { additionalProperties: false };
const nullable = <Schema extends Type.TSchema>(schema: Schema, description?: string) =>
  Type.Union([schema, Type.Null()], description === undefined ? {} : { description });

const Id = Type.String({ minLength: 1, maxLength: 80 });
const Key = Type.String({ minLength: 1, maxLength: 64 });
const Name = Type.String({ minLength: 1, maxLength: AUTOMATION_LIMITS.nameLength, pattern: '\\S' });
const Icon = nullable(
  Type.String({ pattern: '^[a-z0-9]+(-[a-z0-9]+)*$', maxLength: 64 }),
  'A name that means something to the interface; the server only keeps it. Null: none',
);
const Starters = nullable(
  Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 1_000, uniqueItems: true }),
  'Ids of the roles that may start it, among those that hold `automations.start`; null: all of them. No one is above this ' +
    'list, its owner included. Its triggers do not depend on it',
);
const Revision = Type.String({ minLength: 1, maxLength: 64, description: 'The one the caller read' });

/** `bytes` rather than characters are counted by the server; this only bounds the request. */
const Text = Type.String({ maxLength: AUTOMATION_LIMITS.textBytes, description: 'YAML. Kept as it is, comments included' });
const contentDescription =
  'The same as the text, as data: the keys and values described in `docs/architecture.md`. What does not change keeps its ' +
  'comments in the text';
const sent = {
  text: Type.Optional(Text),
  content: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: `${contentDescription}. Either this or \`text\`` })),
};
const Content = Type.Unsafe<AutomationContent>(Type.Record(Type.String(), Type.Unknown()));

const DriveSchema = Type.Object({
  device: Type.String(),
  capability: Type.String(),
  critical: Type.Boolean({ description: 'Its sensitivity is `critical`' }),
  leavesSafe: Type.Boolean({ description: 'It may bring it elsewhere than to its safe value. Always true for a script' }),
});

export const AutomationSchema = Type.Object({
  id: Type.String({ description: 'Never changes' }),
  name: Type.String(),
  icon: Icon,
  kind: Type.Enum(['rules', 'script']),
  enabled: Type.Boolean({ description: 'When false, nothing starts it, not even a person' }),
  starters: Starters,
  owner: Type.Object(
    {
      userId: Type.String(),
      name: Type.String({ description: 'As it was when the content was saved' }),
      token: nullable(Type.String(), 'Name of the access token it was saved with; it then has the rights of that token only'),
      status: Type.Enum(['active', 'unavailable'], { description: 'unavailable: gone, disabled or expired. Someone must save the content again' }),
    },
    { description: 'Whoever last saved the content: it drives devices with their rights of the moment' },
  ),
  revision: Type.String({ description: 'Changes each time the content is saved, whatever it says' }),
  savedAt: Type.String({ format: 'date-time' }),
  triggers: Type.Integer({ description: 'How many things start it by themselves' }),
  startLabel: nullable(Type.String(), 'The text its author chose for the button that starts it; null: the usual one'),
  blueprint: nullable(Type.String(), 'Id of the blueprint it was made from: its content then holds only what was put in the inputs'),
  blueprints: Type.Array(Type.String(), { description: 'Ids of all the blueprints it uses, those of some of its actions included' }),
  drives: Type.Array(
    Type.Object({
      ...DriveSchema.properties,
      sharedWith: Type.Array(Type.String(), { description: 'Other automations that may drive it too. The last to write has it' }),
    }),
    { description: 'Everything it may write to' },
  ),
  confirm: Type.Array(Type.Object({ device: Type.String(), capability: Type.String() }), {
    description:
      'Critical capabilities it may move away from their safe value: ask once before starting it, and send `revision` along. The server does not require it',
  }),
  running: Type.Boolean(),
  startRefusal: nullable(
    Type.Enum(['forbidden', 'not_a_starter', 'automation_disabled', 'owner_unavailable', 'invalid_automation']),
    'Why the caller may not start it at the moment, also the code of the error they would get; null when they may',
  ),
  mayStop: Type.Boolean({ description: 'Whether the caller may stop it' }),
});

export const AutomationDetailsSchema = Type.Object({
  ...AutomationSchema.properties,
  text: nullable(Type.String(), 'Null for whoever does not hold `automations.manage`'),
  content: nullable(Content, `${contentDescription}. Null likewise, or when the text can no longer be read`),
  problems: nullable(Type.Array(ProblemSchema), 'What is wrong at the moment, with the devices and the rights as they are. Null likewise'),
});

export const DetachBody = Type.Object({ revision: Revision }, strict);

export const AutomationParams = Type.Object({ id: Id }, strict);

export const CreateAutomationBody = Type.Object(
  { name: Name, icon: Type.Optional(Icon), enabled: Type.Optional(Type.Boolean()), starters: Type.Optional(Starters), ...sent },
  strict,
);

export const UpdateAutomationBody = Type.Object(
  { name: Type.Optional(Name), icon: Type.Optional(Icon), enabled: Type.Optional(Type.Boolean()), starters: Type.Optional(Starters) },
  { ...strict, minProperties: 1 },
);

export const AutomationContentBody = Type.Object({ revision: Revision, ...sent }, strict);

export const AutomationCheckBody = Type.Object(
  {
    automation: Type.Optional(Type.String({ minLength: 1, maxLength: 80, description: 'The one it would replace' })),
    base: Type.Optional(
      Type.String({
        maxLength: AUTOMATION_LIMITS.textBytes,
        description: 'With `content`: the text it is written into, instead of the saved one. For an editor whose text is not saved yet',
      }),
    ),
    ...sent,
  },
  strict,
);

export const AutomationCheckSchema = Type.Object({
  valid: Type.Boolean({ description: 'Whether it could be saved by the caller at the moment' }),
  problems: Type.Array(ProblemSchema),
  text: nullable(Type.String(), 'As it would be kept; null when the content sent cannot be written'),
  content: nullable(Content, 'What the text says; null when it cannot be read'),
  drives: Type.Array(DriveSchema),
});

export const StartAutomationBody = Type.Object(
  {
    revision: Type.Optional(
      Type.String({ minLength: 1, maxLength: 64, description: 'Refuses with `content_changed` if it is no longer that one: send it when someone confirmed what it does' }),
    ),
  },
  strict,
);

export const GiveBackBody = Type.Object({ device: Id, capability: Key }, strict);

export const AutomationStateSchema = Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null()]), {
  description: 'What the topic `automation/<id>` holds; empty without `devices.view`',
});

export const AutomationLogSchema = Type.Array(
  Type.Object({
    number: Type.Integer({ description: 'From 1, since the server started' }),
    at: Type.String({ format: 'date-time' }),
    level: Type.Enum(['info', 'warning', 'error']),
    code: Type.String({ description: '`script` for what a script writes' }),
    text: Type.String(),
    target: nullable(Type.String(), 'Such as `box.level`'),
  }),
);

export const AutomationRoleSchema = Type.Object({ id: Type.String(), name: Type.String() });
