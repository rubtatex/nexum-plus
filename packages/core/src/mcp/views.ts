import { SENSITIVITIES, type Capability } from '@nexumplus/sdk';
import { Type, type Static } from 'typebox';
import type { Auth } from '../access/accounts.ts';
import { ceilingFor, programRefusalFor } from '../access/command-rights.ts';
import { CEILING_SOURCES, PROGRAM_REFUSALS } from '../access/refusals.ts';
import { AutomationSchema } from '../api/automation-schemas.ts';
import { type AttributeSchema, DeviceInfoSchema, ScalarSchema } from '../api/device-schemas.ts';
import type { Automation } from '../api/types.ts';
import type { Device } from '../devices/device.ts';
import { isNumeric } from '../devices/values.ts';
import type { Scalar, TopicState } from '../state/topic-state.ts';

/** What a model is shown: the description, the present and the rights of the caller in one place, and no more. */

const nullable = <Schema extends Type.TSchema>(schema: Schema, description: string) => Type.Union([schema, Type.Null()], { description });
const Milliseconds = Type.Object({ min: Type.Number(), max: Type.Number(), default: Type.Number() }, { description: 'Range of durationMs, in milliseconds' });
const Options = Type.Array(Type.Object({ value: Type.String(), label: Type.String() }), { description: 'The values it accepts' });

const capability = {
  key: Type.String({ description: 'What set_capability calls it' }),
  name: Type.String(),
  group: Type.Optional(Type.String()),
  kind: Type.Enum(['level', 'position', 'number', 'toggle', 'choice', 'text', 'action'], {
    description: 'level: an intensity. position: a place to reach. number: a setting. toggle: true or false. choice: one of its options. action: happens once, without a value',
  }),
  role: Type.String(),
  sensitivity: Type.Enum([...SENSITIVITIES]),
  isPersonOnly: Type.Optional(Type.Boolean({ description: 'No assistant may drive it, whatever its token: only the person can, in the interface' })),
  unit: Type.Optional(Type.String()),
  min: Type.Optional(Type.Number()),
  max: Type.Optional(Type.Number({ description: 'Of the range. See ceiling for what this token gets' })),
  step: Type.Optional(Type.Number()),
  options: Type.Optional(Options),
  maxLength: Type.Optional(Type.Integer()),
  duration: Type.Optional(Milliseconds),
  value: Type.Union([...ScalarSchema.anyOf], { description: 'At present. Null when nobody knows, or for an action' }),
  safeValue: Type.Union([...ScalarSchema.anyOf], { description: 'What a stop brings it to. Null: nothing' }),
  playing: nullable(Type.Enum(['once', 'loop']), 'The pattern being played on it'),
  drivable: Type.Boolean({ description: 'Whether this access token may drive it' }),
  refusal: nullable(Type.Enum([...PROGRAM_REFUSALS]), 'Why it may not'),
  ceiling: nullable(
    Type.Object({
      max: Type.Number({ description: 'The highest value this token gets, and the furthest from 0 on a signed range' }),
      from: Type.Enum([...CEILING_SOURCES], { description: 'Whose ceiling it is: of the device for everyone, of the account, or of this access token' }),
    }),
    'Null when it is not a number',
  ),
};

export const CapabilityView = Type.Object(capability);

const FullCapabilityView = Type.Object({
  ...capability,
  when: Type.Optional(
    Type.Object({ capability: Type.String(), in: Type.Array(Type.String()) }, { description: 'Only has an effect while that choice has one of these values' }),
  ),
  maxRise: nullable(Type.Number(), 'How fast a level may rise, per second. Null: at once'),
  playsWith: Type.Array(Type.String(), { description: 'Other capabilities a pattern of this one can move along' }),
});

const device = {
  id: Type.String(),
  name: Type.String(),
  available: Type.Boolean({ description: 'Whether it can be reached. Commands are refused otherwise' }),
};

export const DeviceView = Type.Object({ ...device, capabilities: Type.Array(CapabilityView) });

export const FullDeviceView = Type.Object({
  ...device,
  integration: Type.String(),
  info: DeviceInfoSchema,
  attributes: Type.Array(
    Type.Object({
      key: Type.String(),
      name: Type.String(),
      kind: Type.String(),
      role: Type.String(),
      unit: Type.Optional(Type.String()),
      min: Type.Optional(Type.Number()),
      max: Type.Optional(Type.Number()),
      options: Type.Optional(Options),
      value: Type.Union([...ScalarSchema.anyOf], { description: 'As last read, which may be a while ago. Null when nobody knows' }),
    }),
    { description: 'What it measures' },
  ),
  capabilities: Type.Array(FullCapabilityView),
});

type Attribute = Static<typeof AttributeSchema>;

/** `state` is that of its live topic. */
export function toDeviceView(source: Device, state: TopicState, auth: Auth): Static<typeof DeviceView> {
  const { id, name, available, descriptor } = source;
  return { id, name, available, capabilities: descriptor.capabilities.map((one) => toCapabilityView(source, one, state, auth)) };
}

export function toFullDeviceView(source: Device, state: TopicState, auth: Auth): Static<typeof FullDeviceView> {
  const { descriptor, integrationId } = source;
  return {
    ...toDeviceView(source, state, auth),
    integration: integrationId,
    info: descriptor.info,
    attributes: descriptor.attributes.map((attribute: Attribute) => ({ ...attribute, value: state[`attribute.${attribute.key}`] ?? null })),
    capabilities: descriptor.capabilities.map((one) => ({
      ...toCapabilityView(source, one, state, auth),
      ...(one.when && { when: { capability: one.when.capability, in: [...one.when.in] } }),
      maxRise: source.maxRiseOf(one) ?? null,
      playsWith: 'pattern' in one ? [...(one.pattern?.with ?? [])] : [],
    })),
  };
}

function toCapabilityView(source: Device, one: Capability, state: TopicState, auth: Auth): Static<typeof CapabilityView> {
  const { key, name, group, kind, role, sensitivity, safeValue } = one;
  const target = { auth, device: source, capability: one };
  const refusal = programRefusalFor(target);
  const ceiling = ceilingFor(target);
  const playing = state[`pattern.${key}`];
  return {
    key,
    name,
    ...(group !== undefined && { group }),
    kind,
    role,
    sensitivity,
    ...(one.isPersonOnly && { isPersonOnly: true }),
    ...(isNumeric(one) && { ...(one.unit !== undefined && { unit: one.unit }), min: one.min, max: one.max, step: one.step }),
    ...(one.kind === 'choice' && { options: one.options.map(({ value, label }) => ({ value, label })) }),
    ...(one.kind === 'text' && { maxLength: one.maxLength }),
    ...('duration' in one && one.duration && { duration: one.duration }),
    value: state[`capability.${key}`] ?? null,
    safeValue,
    playing: playing === 'once' || playing === 'loop' ? playing : null,
    drivable: refusal === null,
    refusal,
    ceiling: ceiling ? { max: ceiling.max, from: ceiling.source } : null,
  };
}

const { id, name, kind, enabled, revision, triggers, drives, confirm, running, startRefusal, mayStop } = AutomationSchema.properties;
export const AutomationView = Type.Object({ id, name, kind, enabled, revision, triggers, drives, confirm, running, startRefusal, mayStop });

/** Whose rights it has, who may start it and what is written in it stay out. */
export function toAutomationView(automation: Automation): Static<typeof AutomationView> {
  const { id, name, kind, enabled, revision, triggers, drives, confirm, running, startRefusal, mayStop } = automation;
  return { id, name, kind, enabled, revision, triggers, drives, confirm, running, startRefusal, mayStop };
}

const StepView = Type.Object(
  {
    kind: Type.String({ description: 'The action. `decision`: it depends on something not known yet. `announced`: a script says so' }),
    path: Type.Optional(Type.String()),
    note: Type.Optional(Type.String()),
    target: Type.Optional(Type.String({ description: 'Device and capability, such as `box.level`' })),
    value: Type.Optional(ScalarSchema),
    applied: Type.Optional(Type.Union([...ScalarSchema.anyOf], { description: 'What the limits leave of the value' })),
    durationMs: Type.Optional(Type.Number({ description: 'For wait_until, the longest' })),
    startedAt: Type.Optional(Type.String()),
    drawn: Type.Optional(Type.Boolean({ description: 'Its value or its duration was drawn at random' })),
    skipped: Type.Optional(Type.Boolean({ description: 'It writes nothing, and lasts all the same' })),
    pass: Type.Optional(Type.Number({ description: 'Which turn of the repetition, from 1' })),
    passes: Type.Optional(Type.Number()),
  },
  { description: 'Only what means something for this action' },
);
type StepView = Static<typeof StepView>;

export const RunView = Type.Object({
  id: Type.String({ description: 'What read_log calls run' }),
  running: Type.Boolean(),
  startedAt: nullable(Type.String(), 'When'),
  startedBy: nullable(Type.String(), '`user`, `trigger` or `automation`'),
  startedByName: nullable(Type.String(), 'Who'),
  result: nullable(Type.String(), '`completed`, `stopped`, `failed`, `restarted`, `general_stop` or `server_stopping`. Null while it runs'),
  endedAt: nullable(Type.String(), 'When'),
  errorCode: nullable(Type.String(), 'Why it failed'),
  errorMessage: nullable(Type.String(), 'Same'),
  branches: Type.Array(
    Type.Object({
      branch: Type.Integer(),
      now: nullable(StepView, 'The action in progress'),
      next: nullable(StepView, 'The action to come'),
    }),
    { description: 'One per branch running at once. Empty once it has ended' },
  ),
  taken: Type.Array(Type.Object({ device: Type.String(), capability: Type.String(), by: Type.String() }), {
    description: 'What it no longer writes to, because someone or something else drove it',
  }),
});

const LANE = /^lane\.(\d+)\.(now|next)\.(\w+)$/;
const TAKEN = /^taken\.([^.]+)\.([^.]+)\.name$/;

/** The last run, from the live topic of an automation. Null when there was none since the server started. */
export function toRunView(state: TopicState): Static<typeof RunView> | null {
  if (typeof state.run !== 'string') return null;
  const text = (key: string) => (typeof state[key] === 'string' ? state[key] : null);
  const branches = new Map<number, Record<'now' | 'next', Record<string, Scalar> | null>>();
  const taken: Static<typeof RunView>['taken'] = [];
  for (const [key, value] of Object.entries(state)) {
    const [, lane, when, field] = LANE.exec(key) ?? [];
    if (lane && field) {
      const branch = branches.get(Number(lane)) ?? { now: null, next: null };
      branches.set(Number(lane), branch);
      (branch[when as 'now' | 'next'] ??= {})[field] = value;
    }
    const [, device, capability] = TAKEN.exec(key) ?? [];
    if (device && capability) taken.push({ device, capability, by: String(value) });
  }
  return {
    id: state.run,
    running: state.running === true,
    startedAt: text('startedAt'),
    startedBy: text('startedBy'),
    startedByName: text('startedByName'),
    result: text('result'),
    endedAt: text('endedAt'),
    errorCode: text('errorCode'),
    errorMessage: text('errorMessage'),
    branches: [...branches]
      .sort(([a], [b]) => a - b)
      // The timeline writes the fields of `StepView`, `kind` always among them.
      .map(([branch, { now, next }]) => ({ branch, now: now as StepView | null, next: next as StepView | null })),
    taken,
  };
}
