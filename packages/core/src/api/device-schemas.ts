import {
  ATTRIBUTE_ROLES,
  CAPABILITY_ROLES,
  LINK_LOSS_BEHAVIOURS,
  SENSITIVITIES,
} from '@nexumplus/sdk';
import { Type } from 'typebox';
import { ChosenTargets } from './audio-schemas.ts';
import { CEILING_SOURCES, DRIVE_REFUSALS } from '../access/refusals.ts';

const strict = { additionalProperties: false };

/** Half an hour of a busy script, in a message of a reasonable size. */
const MAX_PATTERN_POINTS = 5_000;

const Key = Type.String({ pattern: '^[a-z][a-z0-9_]*$', maxLength: 64 });
const Label = Type.String({ minLength: 1, maxLength: 128 });
const Unit = Type.String({ minLength: 1, maxLength: 16 });
const Milliseconds = Type.Integer({ minimum: 0, maximum: 86_400_000 });
const NullableNumber = Type.Union([Type.Number(), Type.Null()]);
const NullableText = Type.Union([Type.String(), Type.Null()]);

const OptionSchema = Type.Object({ value: Type.String({ minLength: 1, maxLength: 128 }), label: Label }, strict);
const Options = Type.Array(OptionSchema, { minItems: 1, maxItems: 256 });

const attributeBase = { key: Key, name: Label, role: Type.Enum([...ATTRIBUTE_ROLES]) };

export const AttributeSchema = Type.Union([
  Type.Object(
    {
      ...attributeBase,
      kind: Type.Literal('number'),
      unit: Type.Optional(Unit),
      min: Type.Optional(Type.Number()),
      max: Type.Optional(Type.Number()),
    },
    strict,
  ),
  Type.Object({ ...attributeBase, kind: Type.Literal('boolean') }, strict),
  Type.Object({ ...attributeBase, kind: Type.Literal('text') }, strict),
  Type.Object({ ...attributeBase, kind: Type.Literal('choice'), options: Options }, strict),
]);

const DurationRangeSchema = Type.Object(
  { min: Milliseconds, max: Milliseconds, default: Milliseconds },
  { ...strict, description: 'Milliseconds' },
);

const capabilityBase = {
  key: Key,
  name: Label,
  role: Type.Enum([...CAPABILITY_ROLES]),
  sensitivity: Type.Enum([...SENSITIVITIES]),
  group: Type.Optional(Label),
  when: Type.Optional(
    Type.Object(
      { capability: Key, in: Type.Array(Type.String(), { minItems: 1 }) },
      { ...strict, description: 'Only has an effect while that choice has one of these values' },
    ),
  ),
  limits: Type.Optional(
    Type.Object(
      {
        max: Type.Optional(Type.Number({ description: 'Highest value ever sent' })),
        maxRise: Type.Optional(Type.Number({ exclusiveMinimum: 0, description: 'Highest rise per second' })),
        maxActiveMs: Type.Optional(
          Type.Union([Type.Integer({ minimum: 1, maximum: 86_400_000 }), Type.Null()], {
            description: 'How long it may stay away from its safe value; null: no such limit is needed',
          }),
        ),
      },
      strict,
    ),
  ),
  initialLimit: Type.Optional(
    Type.Object(
      { max: Type.Optional(Type.Number()), maxRise: Type.Optional(Type.Number({ exclusiveMinimum: 0 })) },
      { ...strict, description: 'What the limit of the user was when the device was added' },
    ),
  ),
  linkLoss: Type.Optional(Type.Enum([...LINK_LOSS_BEHAVIOURS])),
  isStopOptional: Type.Optional(
    Type.Boolean({ description: 'Whether someone may choose that a general stop leaves it as it is' }),
  ),
  isAdjustable: Type.Optional(
    Type.Boolean({ description: 'Whether someone may choose its safe value and its sensitivity' }),
  ),
  isPersonOnly: Type.Optional(
    Type.Boolean({ description: 'Refused (`person_only`) to automations, patterns and AI assistants, whatever their rights' }),
  ),
};

const PatternSupportSchema = Type.Object(
  {
    stepMs: Type.Integer({ minimum: 1, maximum: 10_000 }),
    pointsPerFrame: Type.Integer({ minimum: 1, maximum: 100 }),
    with: Type.Optional(
      Type.Array(Key, { maxItems: 8, description: 'Other capabilities whose value a pattern can change along with it' }),
    ),
  },
  { ...strict, description: 'How the device is fed. Without it, a pattern is played with ordinary commands' },
);

const range = {
  min: Type.Number(),
  max: Type.Number(),
  step: Type.Number({ exclusiveMinimum: 0 }),
  unit: Type.Optional(Unit),
};

export const CapabilitySchema = Type.Union([
  Type.Object(
    {
      ...capabilityBase,
      kind: Type.Literal('level'),
      ...range,
      safeValue: NullableNumber,
      pattern: Type.Optional(PatternSupportSchema),
    },
    strict,
  ),
  Type.Object(
    {
      ...capabilityBase,
      kind: Type.Literal('position'),
      ...range,
      duration: DurationRangeSchema,
      safeValue: NullableNumber,
      pattern: Type.Optional(PatternSupportSchema),
    },
    strict,
  ),
  Type.Object(
    { ...capabilityBase, kind: Type.Literal('toggle'), safeValue: Type.Union([Type.Boolean(), Type.Null()]) },
    strict,
  ),
  Type.Object(
    { ...capabilityBase, kind: Type.Literal('choice'), options: Options, safeValue: NullableText },
    strict,
  ),
  Type.Object(
    {
      ...capabilityBase,
      kind: Type.Literal('action'),
      duration: Type.Optional(DurationRangeSchema),
      safeValue: Type.Null(),
    },
    strict,
  ),
  Type.Object({ ...capabilityBase, kind: Type.Literal('number'), ...range, safeValue: NullableNumber }, strict),
  Type.Object(
    {
      ...capabilityBase,
      kind: Type.Literal('text'),
      maxLength: Type.Integer({ minimum: 1, maximum: 10_000 }),
      safeValue: NullableText,
    },
    strict,
  ),
]);

export const DeviceInfoSchema = Type.Object(
  {
    manufacturer: Type.Optional(Type.String()),
    model: Type.Optional(Type.String()),
    firmware: Type.Optional(Type.String()),
    hardware: Type.Optional(Type.String()),
    serialNumber: Type.Optional(Type.String()),
  },
  strict,
);

const Keys = Type.Array(Key, { minItems: 1, maxItems: 64, uniqueItems: true });

const leafBlocks = [
  Type.Object(
    {
      type: Type.Literal('capabilities'),
      layout: Type.Optional(Type.Enum(['column', 'row'], { description: 'column when absent' })),
      capabilities: Keys,
    },
    strict,
  ),
  Type.Object({ type: Type.Literal('attributes'), attributes: Keys }, strict),
  Type.Object({ type: Type.Literal('heading'), text: Label }, strict),
  Type.Object({ type: Type.Literal('text'), text: Type.String({ minLength: 1, maxLength: 512 }) }, strict),
] as const;

const blocks = { minItems: 1, maxItems: 32 };

const BlockCardSchema = Type.Object(
  {
    type: Type.Literal('blocks'),
    key: Key,
    name: Label,
    blocks: Type.Array(
      Type.Union([
        ...leafBlocks,
        Type.Object(
          { type: Type.Literal('group'), title: Type.Optional(Label), blocks: Type.Array(Type.Union([...leafBlocks]), blocks) },
          strict,
        ),
      ]),
      blocks,
    ),
  },
  { ...strict, description: 'Arranges capabilities and attributes of this device, by key' },
);

/** Those of the API: complete, and only the ones that can be shown. */
export const DeviceCardSchema = Type.Union([
  BlockCardSchema,
  Type.Object(
    {
      type: Type.Literal('custom'),
      key: Key,
      name: Label,
      module: Type.String({ description: 'Address of its JavaScript module on this server. It changes with the version of the integration' }),
    },
    { ...strict, description: 'Drawn by JavaScript of the integration' },
  ),
]);

/** What integrations describe their devices with. The same schemas describe the answers of the API. */
export const DescriptorSchema = Type.Object(
  {
    key: Type.String({ minLength: 1, maxLength: 256 }),
    name: Label,
    info: Type.Optional(DeviceInfoSchema),
    attributes: Type.Optional(Type.Array(AttributeSchema, { maxItems: 256 })),
    capabilities: Type.Optional(Type.Array(CapabilitySchema, { maxItems: 256 })),
    cards: Type.Optional(
      Type.Array(Type.Union([BlockCardSchema, Type.Object({ type: Type.Literal('custom'), key: Key }, strict)]), { maxItems: 32 }),
    ),
    minCommandIntervalMs: Type.Optional(Milliseconds),
    playsAudio: Type.Optional(Type.Boolean()),
  },
  strict,
);

const UserLimitSchema = Type.Object({
  capability: Type.String(),
  max: Type.Union([Type.Number(), Type.Null()], { description: 'Null: only what the integration declares' }),
  maxRise: Type.Union([Type.Number(), Type.Null()], { description: 'Per second. Null: same' }),
});

const SafeValue = Type.Union([Type.Number(), Type.Boolean(), Type.String({ maxLength: 128 }), Type.Null()], {
  description: 'Of the type its kind fixes. Null: a stop leaves it as it is. Absent: what the integration declares',
});
const AdjustedSensitivity = Type.Enum([...SENSITIVITIES], { description: 'Absent: what the integration declares' });

const AdjustmentSchema = Type.Object({
  capability: Type.String(),
  safeValue: Type.Optional(SafeValue),
  sensitivity: Type.Optional(AdjustedSensitivity),
});

const LimitedBy = Type.Union([Type.Enum([...CEILING_SOURCES]), Type.Null()], {
  description: 'Whose ceiling lowered it: of the device for everyone, of the account, or of the access token',
});

const DeviceAccessSchema = Type.Object(
  {
    configure: Type.Boolean({ description: 'Whether the caller may rename it, limit it, adjust it and remove it' }),
    capabilities: Type.Array(
      Type.Object({
        capability: Type.String(),
        refusal: Type.Union([Type.Enum([...DRIVE_REFUSALS]), Type.Null()], {
          description: 'Null: the caller may drive it. Otherwise the code of the error a command would get',
        }),
        max: NullableNumber,
        maxFrom: LimitedBy,
      }),
      { description: 'One per capability, in the same order. `max`: the highest value the caller would get; null when it is not a number' },
    ),
  },
  { description: 'What the caller of this request may do with it. Live in the topic `access`' },
);

export const DeviceSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  integration: Type.String({ description: 'Integration id' }),
  entry: Type.String({ description: 'Entry id' }),
  info: DeviceInfoSchema,
  available: Type.Boolean(),
  revision: Type.Integer({
    description: 'Changes when the description does: read it again when the live topic shows another one',
  }),
  attributes: Type.Array(AttributeSchema),
  capabilities: Type.Array(CapabilitySchema, { description: 'With the safe values and sensitivities in force' }),
  cards: Type.Array(DeviceCardSchema, {
    description: 'What a dashboard can show it with, besides the plain device card. Names and texts are those of its integration',
  }),
  adjustments: Type.Array(AdjustmentSchema, { description: 'What users chose for adjustable capabilities' }),
  userLimits: Type.Array(UserLimitSchema, { description: 'Limits set by users, only where there is one' }),
  keptAtStop: Type.Array(Type.String(), { description: 'Capabilities that a general stop leaves as they are' }),
  audio: Type.Union([Type.Object({ targets: ChosenTargets }), Type.Null()], {
    description: 'Null when it makes no sound. What each output does with its latest one is in the live topic, under `sound.<output>`',
  }),
  access: DeviceAccessSchema,
});

export const ScalarSchema = Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null()]);

export const DeviceStateSchema = Type.Record(Type.String(), ScalarSchema, {
  description: 'Same keys as the live topic `device/<id>`',
});

export const DeviceParams = Type.Object({ id: Type.String({ minLength: 1, maxLength: 80 }) }, strict);

export const UpdateDeviceBody = Type.Object(
  { name: Type.String({ minLength: 1, maxLength: 64, pattern: '\\S' }) },
  strict,
);

export const LimitParams = Type.Object(
  { id: Type.String({ minLength: 1, maxLength: 80 }), capability: Type.String({ minLength: 1, maxLength: 64 }) },
  strict,
);

export const LimitBody = Type.Object(
  {
    max: Type.Union([Type.Number(), Type.Null()]),
    maxRise: Type.Optional(
      Type.Union([Type.Number({ exclusiveMinimum: 0 }), Type.Null()], { description: 'Per second. Levels only' }),
    ),
  },
  strict,
);

export const AdjustmentBody = Type.Object(
  { safeValue: Type.Optional(SafeValue), sensitivity: Type.Optional(AdjustedSensitivity) },
  strict,
);

export const StopSettingBody = Type.Object(
  { keep: Type.Boolean({ description: 'True: left as it is. False: brought to its safe value, as by default' }) },
  strict,
);

export const CommandBody = Type.Object(
  {
    capability: Type.String({ minLength: 1, maxLength: 64 }),
    value: Type.Optional(
      Type.Union([Type.Number(), Type.Boolean(), Type.String({ maxLength: 10_000 }), Type.Null()], {
        description: 'Of the type its kind fixes. Absent for an action.',
      }),
    ),
    durationMs: Type.Optional(
      Type.Integer({ minimum: 0, description: 'For a position, or an action that has a duration' }),
    ),
  },
  strict,
);

export const CommandResultSchema = Type.Object({
  device: Type.String(),
  capability: Type.String(),
  requested: ScalarSchema,
  applied: Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null()], {
    description: 'After limits. Null for an action.',
  }),
  limited: Type.Boolean({ description: 'True when a limit made it lower than requested' }),
  limitedBy: LimitedBy,
  durationMs: Type.Union([Type.Integer(), Type.Null()]),
  delivery: Type.Enum(['confirmed', 'sent', 'ramping', 'superseded'], {
    description:
      'confirmed: acknowledged by the device; sent: it does not acknowledge; ramping: rising to the applied ' +
      'value; superseded: a later command replaced it before it left',
  }),
});

export const PatternSchema = Type.Object(
  {
    points: Type.Array(
      Type.Object(
        {
          atMs: Type.Integer({ minimum: 0, maximum: 86_400_000, description: 'From the beginning' }),
          value: Type.Number(),
          with: Type.Optional(
            Type.Record(Type.String({ maxLength: 64 }), Type.Number(), {
              description: 'Other capabilities among those the pattern of this one accepts. The same in every point',
            }),
          ),
        },
        strict,
      ),
      { minItems: 1, maxItems: MAX_PATTERN_POINTS },
    ),
    durationMs: Type.Optional(
      Type.Integer({ minimum: 0, maximum: 86_400_000, description: 'The time of the last point when absent' }),
    ),
    loop: Type.Optional(Type.Boolean({ description: 'Starts again until something replaces it' })),
    interpolation: Type.Optional(
      Type.Enum(['linear', 'step'], { description: 'linear when absent; step: each value holds until the next' }),
    ),
  },
  strict,
);

export const PatternBody = Type.Object(
  { capability: Type.String({ minLength: 1, maxLength: 64 }), pattern: PatternSchema },
  strict,
);

export const PatternResultSchema = Type.Object({
  device: Type.String(),
  capability: Type.String(),
  limited: Type.Boolean({ description: 'True when a ceiling lowers some of its points, or of the values along' }),
  limitedBy: LimitedBy,
  durationMs: Type.Integer(),
  loop: Type.Boolean(),
  delivery: Type.Enum(['confirmed', 'sent', 'ramping', 'superseded'], { description: 'Of what it begins with' }),
});

export const StopOutcomeSchema = Type.Enum(['pending', 'confirmed', 'unconfirmed', 'not_sent'], {
  description:
    'pending: being stopped; confirmed: the device acknowledged; unconfirmed: sent, without acknowledgement; ' +
    'not_sent: it could not be reached',
});

export const SafetySchema = Type.Object({
  active: Type.Boolean({ description: 'While true, commands are refused, except the one that opens a lock in `kept`' }),
  stoppedAt: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
  stoppedBy: Type.Union([Type.Object({ id: Type.String(), name: Type.String() }), Type.Null()]),
  devices: Type.Array(
    Type.Object({
      id: Type.String(),
      outcome: StopOutcomeSchema,
      kept: Type.Array(Type.Object({ capability: Type.String(), value: ScalarSchema }), {
        description: 'Locks left as they were by choice, unless they were open. Null: nobody knows how they are',
      }),
    }),
  ),
});
