import { Type } from 'typebox';
import { COMPARED } from '../storage/storage.ts';
import { STEPS } from '../update/update.ts';
import { BlockerSchema } from './schemas.ts';

const strict = { additionalProperties: false };
const NullableText = (description: string) => Type.Union([Type.String(), Type.Null()], { description });
const NullableTime = (description: string) => Type.Union([Type.String({ format: 'date-time' }), Type.Null()], { description });
const Time = (description: string) => Type.String({ format: 'date-time', description });
const Version = Type.String({ minLength: 1, maxLength: 64 });
const Sha256 = Type.String({ pattern: '^[0-9a-f]{64}$', description: 'In hexadecimal, lower case' });
const Blockers = Type.Array(BlockerSchema, {
  description: 'What drives devices at the moment, and those being driven. While there is any, nothing can be confirmed',
});

export const UpdateOutcomeSchema = Type.Object({
  result: Type.Enum(['done', 'undone', 'failed', 'replaced'], {
    description:
      '`done`: the other version runs. `undone`: it did not work, and the version before is back with its data. `failed`: the ' +
      'data could not be saved, nothing changed. `replaced`: the files of the version in use were damaged, the one before was started',
  }),
  kind: Type.Enum(['update', 'return']),
  from: Type.String(),
  to: NullableText('The version that was wanted'),
  reason: NullableText(
    'Unless `done`: `did_not_start`, `not_confirmed` (no answer within 90 seconds), `files_missing`, `not_applied` (its data could ' +
      'not be put in place), `backup_failed`, `stop_timeout` (the server did not stop in time)',
  ),
  message: NullableText('What was said of it, in English. Plain text'),
  data: Type.Enum(['kept', 'restored', 'lost'], {
    description: '`kept`: untouched. `restored`: as it was before. `lost`: the backup was missing, the data stayed as it was found',
  }),
  at: Time('When this was learned'),
  read: Type.Boolean({ description: 'Whether someone who may update has seen it' }),
});

export const UpdateSchema = Type.Object({
  version: Type.String({ description: 'The one running' }),
  installation: Type.Enum(['installer', 'hand'], { description: '`hand`: this server cannot change its own version' }),
  checks: Type.Object({
    automatic: Type.Boolean({ description: 'Whether the server asks GitHub once a day by itself. It never installs by itself' }),
    running: Type.Boolean(),
    checkedAt: NullableTime('The last time GitHub answered'),
    rateLimitedUntil: NullableTime('GitHub does not answer this address before that'),
    error: NullableText('The code of what went wrong the last time, such as `github_unreachable` or `no_release`'),
  }),
  available: Type.Union(
    [
      Type.Object({
        version: Type.String(),
        publishedAt: NullableTime('When it was published'),
        notes: Type.String({ description: 'Plain text written by whoever published it' }),
        size: Type.Union([Type.Integer(), Type.Null()], { description: 'Of the download for this machine, in bytes' }),
        next: NullableText(
          'The version to ask a preview of now: this one, or one that has to be installed before. Null when the server cannot install it',
        ),
        obstacle: Type.Union([Type.Enum(['installer_needed', 'unsupported_architecture', 'incomplete_release']), Type.Null()], {
          description:
            'Why this version cannot be installed from here. `installer_needed`: the installer has to be run again. ' +
            '`incomplete_release`: something of it is missing, often because it is still being published',
        }),
      }),
      Type.Null(),
    ],
    { description: 'The latest release, when it is later than the version running' },
  ),
  previous: Type.Union([Type.Object({ version: Type.String(), savedAt: Time('When its data was saved') }), Type.Null()], {
    description: 'The version one can return to',
  }),
  step: Type.Union([Type.Enum([...STEPS]), Type.Null()], { description: 'What is under way' }),
  target: NullableText('The version it is about'),
  download: Type.Union([Type.Object({ received: Type.Integer(), total: Type.Integer() }), Type.Null()], { description: 'In bytes' }),
  settling: Type.Boolean({
    description: 'This version has just been started for the first time: in the next seconds the one before may still come back',
  }),
  outcome: Type.Union([UpdateOutcomeSchema, Type.Null()], { description: 'What became of the last change of version' }),
});

export const UpdateSettingsBody = Type.Object({ automaticCheck: Type.Boolean() }, strict);
export const UpdatePreviewBody = Type.Object(
  { version: Type.Optional(Type.String({ minLength: 1, maxLength: 64, description: 'The latest one when it is left out' })) },
  strict,
);
export const ConfirmUpdateBody = Type.Object({ sha256: Sha256 }, strict);
export const ReturnBody = Type.Object({ version: Version }, strict);

export const UpdatePreviewSchema = Type.Object({
  id: Type.String(),
  version: Type.String(),
  installedVersion: Type.String(),
  sha256: Sha256,
  size: Type.Integer({ description: 'In bytes' }),
  publishedAt: NullableTime('When it was published'),
  notes: Type.String({ description: 'Plain text written by whoever published it' }),
  checkedAgainst: Type.Array(Type.Enum(['release', 'github']), {
    description: '`release`: the list of SHA-256 attached to the release. `github`: the one GitHub made itself when the file arrived',
  }),
  nodeVersion: Type.String(),
  convertsData: Type.Boolean({
    description: 'It changes the format of the data, which the present version could not read any more. It is saved in any case',
  }),
  expiresAt: Time('After that, another has to be asked'),
  blockers: Blockers,
});

const Names = Type.Array(Type.String(), { description: 'At most 100' });
export const ReturnPreviewSchema = Type.Object({
  version: Type.String(),
  savedAt: Time('The data comes back as it was at that moment'),
  lost: Type.Array(
    Type.Object({
      kind: Type.Enum([...COMPARED]),
      counts: Type.Object({
        added: Type.Integer({ description: 'Would be gone' }),
        changed: Type.Integer({ description: 'Would be as before' }),
        removed: Type.Integer({ description: 'Would be back. For `tokens` and `accounts`, they work again' }),
      }),
      names: Type.Union([Type.Object({ added: Names, changed: Names, removed: Names }), Type.Null()], {
        description: 'Null for someone who has not the permission to see these things',
      }),
    }),
    { description: 'Only the kinds where something changed since' },
  ),
  settingsChanged: Type.Boolean(),
  history: Type.Enum(['kept', 'set_aside'], {
    description: '`set_aside`: the previous version cannot read the log and the curves; it begins others, and these stay in the backup',
  }),
  blockers: Blockers,
});
