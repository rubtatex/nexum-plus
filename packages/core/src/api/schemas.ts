import { SENSITIVITIES } from '@nexumplus/sdk';
import { Type } from 'typebox';
import { PERMISSIONS, TOKEN_KINDS } from '../access/permissions.ts';
import { NETWORK_NAME_STATES } from '../system/network-name.ts';
import { NETWORK_NAME_MAX_LENGTH, NETWORK_NAME_PATTERN, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, USERNAME_PATTERN } from './limits.ts';

const strict = { additionalProperties: false };

const Id = Type.String({ minLength: 1, maxLength: 64 });
const DateTime = Type.String({ format: 'date-time' });
const Username = Type.String({
  minLength: 2,
  maxLength: 32,
  pattern: USERNAME_PATTERN,
  description: 'Letters, digits, dot, dash and underscore. Case-insensitive.',
});
/** The pattern refuses names made only of spaces. */
const DisplayName = Type.String({ minLength: 1, maxLength: 64, pattern: '\\S' });
const NewPassword = Type.String({ minLength: PASSWORD_MIN_LENGTH, maxLength: PASSWORD_MAX_LENGTH });
const ExistingPassword = Type.String({ minLength: 1, maxLength: PASSWORD_MAX_LENGTH });
const PermissionName = Type.Enum([...PERMISSIONS]);

export const ProblemSchema = Type.Object({
  severity: Type.Enum(['error', 'warning'], {
    description: 'An error prevents saving. A warning is something that will not work, or not as written',
  }),
  code: Type.String(),
  message: Type.String(),
  path: Type.String({ description: 'A JSON pointer into the content, such as `/actions/2/to`; empty for the whole' }),
  line: Type.Union([Type.Integer(), Type.Null()], { description: 'In the text, from 1; null when it has no place there' }),
  column: Type.Union([Type.Integer(), Type.Null()]),
});

export const BlockerSchema = Type.Object({
  kind: Type.Enum(['automation', 'device']),
  id: Type.String(),
  name: Type.String(),
  reasons: Type.Array(Type.Enum(['playing', 'changing', 'active', 'recent_command', 'kept_lock']), {
    description:
      'Of a device. `playing`: a pattern. `changing`: a value on its way, or rising. `active`: away from its safe value. ' +
      '`recent_command`: driven in the last 10 seconds. `kept_lock`: left closed by a general stop, it would open',
  }),
});

export const ErrorSchema = Type.Object({
  error: Type.Object({
    code: Type.String(),
    message: Type.String(),
    refusal: Type.Optional(
      Type.Object(
        { integration: Type.String({ description: 'Integration id' }), code: Type.String() },
        {
          description:
            'Only with the code `command_refused`: who refused and why. The message is then a text of that ' +
            'integration, to look up in its translations',
        },
      ),
    ),
    path: Type.Optional(
      Type.String({ description: 'Which part of the body is wrong, as a JSON pointer such as `/sections/0/cards/2`' }),
    ),
    problems: Type.Optional(
      Type.Array(ProblemSchema, { description: 'Only with the codes `invalid_automation` and `invalid_blueprint`: everything that is wrong with it' }),
    ),
    blockers: Type.Optional(
      Type.Array(BlockerSchema, { description: 'With the code `device_in_use`: what drives devices, and those being driven. With `blueprint_in_use`: the automations that use it' }),
    ),
    version: Type.Optional(Type.String({ description: 'Only with the code `too_old`: the version to install first' })),
  }),
});

const NullableDateTime = Type.Union([DateTime, Type.Null()]);
const Permissions = Type.Array(PermissionName, { uniqueItems: true });
const TokenPermissions = Type.Array(PermissionName, { uniqueItems: true, minItems: 1 });
const TokenKind = Type.Enum([...TOKEN_KINDS], {
  description: '`api`: accepted by this API and the WebSocket. `mcp`: accepted by the MCP server only. It never changes',
});
const DeviceId = Type.String({ minLength: 1, maxLength: 80 });

const restrictions = {
  devices: Type.Union([Type.Array(DeviceId, { maxItems: 1_000 }), Type.Null()], {
    description: 'The only devices it may drive and configure; null: all. The others stay visible',
  }),
  maxSensitivity: Type.Union([Type.Enum([...SENSITIVITIES]), Type.Null()], {
    description: 'It drives nothing more sensitive than that; null: no such restriction',
  }),
};
const ceiling = { device: DeviceId, capability: Type.String({ minLength: 1, maxLength: 64 }), max: Type.Number() };
const aboutCeilings = 'The highest value it may ask for, never above the limit of the device';

export const RestrictionsSchema = Type.Object({
  ...restrictions,
  ceilings: Type.Array(
    Type.Object({
      ...ceiling,
      dormant: Type.Boolean({
        description:
          'Its device was removed, or no longer has this capability. It applies again if they come back; leave it ' +
          'out of the list to forget it',
      }),
    }),
    { description: aboutCeilings },
  ),
});

const ceilingsBody = Type.Array(
  Type.Object(
    { ...ceiling, dormant: Type.Optional(Type.Boolean({ description: 'Ignored: accepted so that a list can be sent back' })) },
    strict,
  ),
  { maxItems: 1_000, description: aboutCeilings },
);
const RestrictionsBody = Type.Partial(Type.Object({ ...restrictions, ceilings: ceilingsBody }), {
  ...strict,
  description: 'What is absent stays as it is; on creation, it is what the caller holds',
});
const Expiry = Type.Union([DateTime, Type.Null()], { description: 'When it stops working; null: never' });

export const IdParams = Type.Object({ id: Id }, strict);

export const UserSchema = Type.Object({
  id: Type.String(),
  username: Type.String(),
  displayName: Type.String(),
  role: Type.String({ description: 'Role id' }),
  disabled: Type.Boolean(),
  createdAt: DateTime,
  restrictions: RestrictionsSchema,
  expiresAt: NullableDateTime,
  expired: Type.Boolean(),
});

export const ManagedUserSchema = Type.Object({
  ...UserSchema.properties,
  manageable: Type.Boolean({ description: 'Whether the caller may change it: false when it holds more than they do' }),
});

export const IdentitySchema = Type.Object({
  user: UserSchema,
  role: Type.Object({ id: Type.String(), name: Type.String() }),
  token: Type.Union([Type.Object({ id: Type.String(), name: Type.String() }), Type.Null()], {
    description: 'The access token used, if any. What follows is then what it gives, not what its owner holds',
  }),
  permissions: Type.Array(PermissionName),
  restrictions: RestrictionsSchema,
  expiresAt: Type.Union([DateTime, Type.Null()], { description: 'Of the account or of the token: the earlier' }),
});

export const RoleSchema = Type.Object({
  id: Type.String(),
  name: Type.String(),
  permissions: Type.Array(PermissionName),
  provided: Type.Boolean({ description: 'Comes with the server: it cannot be changed or deleted, only copied' }),
  users: Type.Integer({ description: 'How many accounts have it. It cannot be deleted while there are some' }),
  grantable: Type.Boolean({
    description: 'Whether the caller holds all its permissions, without which they cannot give, change or delete it',
  }),
});

export const CreateRoleBody = Type.Object({ name: DisplayName, permissions: Permissions }, strict);

export const UpdateRoleBody = Type.Object(
  { name: Type.Optional(DisplayName), permissions: Type.Optional(Permissions) },
  { ...strict, minProperties: 1 },
);

const NetworkNameState = Type.Enum([...NETWORK_NAME_STATES], {
  description:
    '`held`: the name leads here. `probing`: whether it is free is being asked. `taken`: other machines have all of them. ' +
    '`no_network`: waiting for one. `local_only`: the server only listens to its own machine',
});
const NetworkHost = Type.Union([Type.String(), Type.Null()], {
  description: 'The name that leads here on the local network, such as `nexum.local` or `nexum-2.local`. Null unless it is held',
});

export const OnboardingStatusSchema = Type.Object({
  needed: Type.Boolean({ description: 'True while no user exists' }),
  networkName: Type.Object({ state: NetworkNameState, host: NetworkHost }),
});

export const OnboardingBody = Type.Object(
  { username: Username, displayName: Type.Optional(DisplayName), password: NewPassword },
  strict,
);

export const LoginBody = Type.Object(
  { username: Type.String({ minLength: 1, maxLength: 64 }), password: ExistingPassword },
  strict,
);

export const ChangePasswordBody = Type.Object(
  { currentPassword: ExistingPassword, newPassword: NewPassword },
  strict,
);

export const CreateUserBody = Type.Object(
  {
    username: Username,
    displayName: Type.Optional(DisplayName),
    role: Id,
    password: NewPassword,
    restrictions: Type.Optional(RestrictionsBody),
    expiresAt: Type.Optional(Expiry),
  },
  strict,
);

export const UpdateUserBody = Type.Object(
  {
    displayName: Type.Optional(DisplayName),
    role: Type.Optional(Id),
    disabled: Type.Optional(Type.Boolean()),
    password: Type.Optional(NewPassword),
    restrictions: Type.Optional(RestrictionsBody),
    expiresAt: Type.Optional(Expiry),
  },
  { ...strict, minProperties: 1 },
);

export const AccessTokenSchema = Type.Object({
  id: Type.String(),
  kind: TokenKind,
  name: Type.String(),
  createdAt: DateTime,
  lastUsedAt: NullableDateTime,
  permissions: Type.Array(PermissionName, { description: 'As chosen' }),
  restrictions: RestrictionsSchema,
  expiresAt: NullableDateTime,
  expired: Type.Boolean(),
  effective: Type.Object(
    {
      permissions: Type.Array(PermissionName),
      restrictions: RestrictionsSchema,
      expiresAt: NullableDateTime,
    },
    { description: 'What it gives at the moment: the above, within what its owner holds' },
  ),
});

export const CreateAccessTokenBody = Type.Object(
  {
    kind: TokenKind,
    name: DisplayName,
    permissions: TokenPermissions,
    restrictions: Type.Optional(RestrictionsBody),
    expiresAt: Type.Optional(Expiry),
  },
  strict,
);

export const UpdateAccessTokenBody = Type.Object(
  {
    name: Type.Optional(DisplayName),
    permissions: Type.Optional(TokenPermissions),
    restrictions: Type.Optional(RestrictionsBody),
    expiresAt: Type.Optional(Expiry),
  },
  { ...strict, minProperties: 1 },
);

export const UserTokenParams = Type.Object({ id: Id, tokenId: Id }, strict);

export const CreatedAccessTokenSchema = Type.Object({
  token: Type.String({ description: 'The secret. It is returned only once.' }),
  accessToken: AccessTokenSchema,
});

export const SystemInfoSchema = Type.Object({
  version: Type.String(),
  uptime: Type.Integer({ description: 'Seconds since the server started' }),
  nodeVersion: Type.String(),
  platform: Type.String(),
  arch: Type.String(),
});

export const SettingsSchema = Type.Object({
  name: Type.String({ description: 'Name of this installation' }),
});

export const UpdateSettingsBody = Type.Object(
  { name: Type.Optional(DisplayName) },
  { ...strict, minProperties: 1 },
);

export const NetworkNameSchema = Type.Object({
  enabled: Type.Boolean(),
  name: Type.String({ description: 'The name wanted, without `.local`' }),
  state: NetworkNameState,
  host: NetworkHost,
  url: Type.Union([Type.String(), Type.Null()], { description: 'Where the interface opens with that name, port included' }),
});

export const UpdateNetworkNameBody = Type.Object(
  {
    enabled: Type.Optional(Type.Boolean()),
    name: Type.Optional(
      Type.String({
        maxLength: NETWORK_NAME_MAX_LENGTH,
        pattern: NETWORK_NAME_PATTERN,
        description: 'Without `.local`: lowercase letters, digits and dashes, not at either end',
      }),
    ),
  },
  { ...strict, minProperties: 1 },
);

const SetupStepState = Type.Enum(['pending', 'done', 'skipped']);

export const SetupSchema = Type.Object({
  finished: Type.Boolean({ description: 'True once no step is pending' }),
  sound: SetupStepState,
  settings: SetupStepState,
  integrations: SetupStepState,
});

export const UpdateSetupBody = Type.Object(
  { sound: Type.Optional(SetupStepState), settings: Type.Optional(SetupStepState), integrations: Type.Optional(SetupStepState) },
  { ...strict, minProperties: 1 },
);
