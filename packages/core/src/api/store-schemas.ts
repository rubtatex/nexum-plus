import { TRANSPORTS } from '@nexumplus/sdk';
import { Type } from 'typebox';
import { INDEX_STATES } from '../store/listing.ts';
import { OPERATIONS } from '../store/store.ts';

const strict = { additionalProperties: false };
const NullableText = (description: string) => Type.Union([Type.String(), Type.Null()], { description });
const NullableTime = (description: string) =>
  Type.Union([Type.String({ format: 'date-time' }), Type.Null()], { description });

const Id = Type.String({ minLength: 1, maxLength: 64 });
const Version = Type.String({ minLength: 1, maxLength: 64 });
const Sha256 = Type.String({ pattern: '^[0-9a-f]{64}$', description: 'In hexadecimal, lower case' });

export const StoreIntegrationSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  description: NullableText('In English'),
  source: Type.Enum(['official', 'listed', 'address'], {
    description:
      '`official`: comes with the server and changes only with it. `listed`: in the list of community integrations, which ' +
      'is no audit. `address`: installed from the address of its repository, and not in the list',
  }),
  repository: NullableText('`owner/name` on GitHub; null for an official one'),
  issuesUrl: NullableText(
    'Where to report a bug: `https://github.com/<owner>/<name>/issues`, of the server for an official one. Null when its ' +
      'repository is not known',
  ),
  version: NullableText('The one installed; null when it is not installed'),
  installedAt: NullableTime('When this version was installed'),
  sha256: NullableText('Of the archive it was installed from'),
  enabled: Type.Boolean(),
  error: NullableText('Why its code could not be loaded'),
  entries: Type.Integer({ description: 'How many entries it has. One that is not installed may have left some' }),
  availableVersion: NullableText('Of its latest release, for one that is installed; null when nobody knows'),
  availableSince: NullableTime('When that release was published'),
  updateAvailable: Type.Boolean(),
  checkError: NullableText('The code of what went wrong the last time its repository was asked, such as `no_release`'),
  previousVersion: NullableText('The version kept to come back to'),
  broken: Type.Union([Type.Object({ code: Type.String(), message: Type.String() }), Type.Null()], {
    description:
      'Why what is installed could not be used when the server started: `files_missing`, `bad_manifest`, ' +
      '`incompatible_sdk`. For an official one, `reserved_id`: a community integration of the same id is left unused',
  }),
  operation: Type.Union([Type.Enum([...OPERATIONS]), Type.Null()]),
  failure: Type.Union([Type.Object({ version: Type.String(), message: Type.String() }), Type.Null()], {
    description: 'The last version that did not work, so that the present one stayed. Forgotten with the next success',
  }),
});

export const StoreSchema = Type.Object({
  index: Type.Object({
    source: Type.String({ description: '`owner/name/branch/file.json` on GitHub' }),
    state: Type.Enum([...INDEX_STATES], {
      description:
        '`unread`: not asked for since the server started. `ok`. `unreachable`. `invalid`: not a list. `unsupported`: written for a later ' +
        'server. What is listed is always what the last good reading gave',
    }),
    readAt: NullableTime('The last good reading'),
    ignored: Type.Integer({ description: 'How many entries of the list cannot be used' }),
  }),
  checks: Type.Object({
    automatic: Type.Boolean({ description: 'Whether the server asks GitHub once a day by itself' }),
    running: Type.Boolean(),
    checkedAt: NullableTime('The last time everything could be asked'),
    rateLimitedUntil: NullableTime('GitHub does not answer this address before that'),
  }),
  updates: Type.Integer({ description: 'How many of the installed ones have a later version' }),
  integrations: Type.Array(StoreIntegrationSchema),
});

export const StorePreviewBody = Type.Union(
  [
    Type.Object({ id: Id }, strict),
    Type.Object(
      { repository: Type.String({ minLength: 1, maxLength: 200, description: '`owner/name` or `https://github.com/owner/name`' }) },
      strict,
    ),
  ],
  { description: 'An integration of the store, installed or not, or the address of a repository' },
);

export const StorePreviewSchema = Type.Object({
  id: Type.String(),
  sha256: Type.String({ description: 'Of the archive that was downloaded: what a confirmation must name' }),
  size: Type.Integer({ description: 'Of the archive, in bytes' }),
  expiresAt: Type.String({ format: 'date-time' }),
  action: Type.Enum(['install', 'update', 'repair'], { description: '`repair`: what is installed could not be used' }),
  integration: Type.Object({
    id: Type.String(),
    name: Type.String(),
    description: NullableText('In English'),
    version: Type.String(),
  }),
  repository: Type.String(),
  listed: Type.Boolean({ description: 'Whether the list has this repository' }),
  listedRepository: NullableText('When the list has this id with another repository: that one'),
  asks: Type.Object(
    {
      transports: Type.Array(Type.Enum([...TRANSPORTS])),
      cards: Type.Array(Type.String(), { description: 'Names of the cards that run in the page of whoever looks at them' }),
      discovery: Type.Array(Type.String(), { description: 'Where it recognises devices: `serial`, `bluetooth`, `mdns`' }),
    },
    { description: 'What its manifest declares. This limits nothing: its code runs in the server with all its rights' },
  ),
  checkedAgainst: Type.Array(Type.Enum(['index', 'github']), { description: 'Who gave the same SHA-256' }),
  release: Type.Object({
    tag: Type.String(),
    publishedAt: NullableTime('Null when GitHub does not say'),
    notes: Type.String({ description: 'Markdown written by its author. Show it as text' }),
  }),
  installedVersion: NullableText('The version it takes the place of'),
  enabled: Type.Boolean({ description: 'Whether it is in use: its devices then stop during the update' }),
  entries: Type.Integer({ description: 'Entries it will get, those left by one that was removed included' }),
  formerRepository: NullableText('When these entries were made by an integration from another repository: that one'),
});

export const ConfirmPreviewBody = Type.Object({ sha256: Sha256 }, strict);

export const GoBackBody = Type.Object({ version: Version }, strict);

export const RemoveQuery = Type.Object(
  {
    entries: Type.Optional(
      Type.Enum(['keep', 'forget'], {
        description: '`keep`, the default: installing it again brings its devices back. `forget` removes them for good',
      }),
    ),
  },
  strict,
);

export const UpdateStoreSettingsBody = Type.Object({ automaticCheck: Type.Boolean() }, strict);
