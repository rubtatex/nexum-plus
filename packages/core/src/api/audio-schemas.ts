import { Type } from 'typebox';

const strict = { additionalProperties: false };

const OutputId = Type.String({ minLength: 1, maxLength: 200 });
const Targets = Type.Array(OutputId, {
  minItems: 1,
  maxItems: 64,
  uniqueItems: true,
  description: 'Ids of outputs. `clients` stands for every browser and app connected with sound on when a sound starts',
});

/** What was chosen, if anything was. */
export const ChosenTargets = Type.Union([Targets, Type.Null()], { description: 'Null: no choice, the default counts' });

const AudioOutputSchema = Type.Object({
  id: Type.String({ description: '`server:<ALSA name>`, `client:<id>` or `integration:<entry>:<key>`. Contains no dot' }),
  kind: Type.Enum(['server', 'client', 'integration']),
  name: Type.String(),
  available: Type.Boolean({ description: 'Whether it would play now. For a browser or an app: connected, with sound on' }),
  integration: Type.Union([Type.String(), Type.Null()], { description: 'Id of the integration that brings it: the name is then one of its texts' }),
});

export const AudioSchema = Type.Object({
  outputs: Type.Array(AudioOutputSchema, { description: 'With those someone chose that are not there at the moment' }),
  default: Type.Object(
    {
      targets: Type.Array(Type.String()),
      chosen: Type.Boolean({ description: 'False: the default output of the server when it has one, otherwise `clients`' }),
    },
    { description: 'Where devices without a choice of their own are heard' },
  ),
});

export const AudioTargetsBody = Type.Object({ targets: ChosenTargets }, strict);

export const AudioTestSchema = Type.Object({
  failures: Type.Array(Type.Object({ output: Type.String(), reason: Type.Enum(['unavailable', 'blocked', 'failed']) }), {
    description: 'Where it was not heard: empty when it was everywhere, or was stopped. `clients` when none was connected',
  }),
});

export const AudioClientSchema = Type.Object({
  id: Type.String(),
  output: Type.String({ description: 'Its id among the outputs' }),
  name: Type.String(),
  account: Type.Object({ id: Type.String(), name: Type.String() }),
  connected: Type.Boolean(),
  lastSeenAt: Type.String({ format: 'date-time', description: 'When it connected, or left, for the last time' }),
});

export const AudioClientParams = Type.Object({ id: Type.String({ minLength: 1, maxLength: 64 }) }, strict);

export const UpdateAudioClientBody = Type.Object({ name: Type.String({ minLength: 1, maxLength: 64, pattern: '\\S' }) }, strict);

export const StreamParams = Type.Object({ id: Type.String({ minLength: 1, maxLength: 64 }) }, strict);

export const SharedParams = Type.Object({ key: Type.String({ minLength: 1, maxLength: 64 }) }, strict);
