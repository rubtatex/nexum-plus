import { Type } from 'typebox';
import { requireAuth } from '../../access/guard.ts';
import type { ApiContext, App } from '../context.ts';
import {
  AccessTokenSchema,
  CreateRoleBody,
  CreateUserBody,
  ErrorSchema,
  IdParams,
  ManagedUserSchema,
  RoleSchema,
  UpdateRoleBody,
  UpdateUserBody,
  UserTokenParams,
} from '../schemas.ts';
import { toAccessToken, toGrant, toManagedUser, toRole } from '../serialize.ts';

/** None of these is open to an access token: see `requireAccess` in the guard. */
export function registerUserRoutes(app: App, { accounts }: ApiContext): void {
  const config = { access: 'users.manage' } as const;

  app.get(
    '/users',
    {
      config,
      schema: {
        tags: ['users'],
        summary: 'List users',
        response: { 200: Type.Array(ManagedUserSchema), '4xx': ErrorSchema },
      },
    },
    (request) => accounts.listUsers().map((user) => toManagedUser(user, accounts, requireAuth(request))),
  );

  app.post(
    '/users',
    {
      config,
      schema: {
        tags: ['users'],
        summary: 'Create a user',
        description:
          'Restrictions and expiry are your own when absent. Refused with `exceeds_own_rights` when the role or ' +
          'the restrictions give more than you hold.',
        body: CreateUserBody,
        response: { 201: ManagedUserSchema, '4xx': ErrorSchema },
      },
    },
    async (request, reply) => {
      const auth = requireAuth(request);
      const user = await accounts.createUser(auth, { ...request.body, ...toGrant(request.body) });
      reply.code(201);
      return toManagedUser(user, accounts, auth);
    },
  );

  app.get(
    '/users/:id',
    {
      config,
      schema: {
        tags: ['users'],
        summary: 'Get a user',
        params: IdParams,
        response: { 200: ManagedUserSchema, '4xx': ErrorSchema },
      },
    },
    (request) => toManagedUser(accounts.getUser(request.params.id), accounts, requireAuth(request)),
  );

  app.patch(
    '/users/:id',
    {
      config,
      schema: {
        tags: ['users'],
        summary: 'Change a user',
        description:
          'Applies at once, open connections and patterns being played included. Disabling a user ends their ' +
          'sessions. Setting a password also revokes their access tokens. Refused with `exceeds_own_rights` when ' +
          'the account holds, or would hold, more than you do, and with `last_administrator` when nobody could ' +
          'manage everything for good any more.',
        params: IdParams,
        body: UpdateUserBody,
        response: { 200: ManagedUserSchema, '4xx': ErrorSchema },
      },
    },
    async (request) => {
      const auth = requireAuth(request);
      const changes = { ...request.body, ...toGrant(request.body) };
      return toManagedUser(await accounts.updateUser(auth, request.params.id, changes), accounts, auth);
    },
  );

  app.delete(
    '/users/:id',
    {
      config,
      schema: {
        tags: ['users'],
        summary: 'Delete a user, their sessions and their access tokens',
        params: IdParams,
        response: { 204: Type.Null(), '4xx': ErrorSchema },
      },
    },
    (request, reply) => {
      accounts.deleteUser(requireAuth(request), request.params.id);
      reply.code(204).send(null);
    },
  );

  // --- Access tokens of others

  app.get(
    '/users/:id/tokens',
    {
      config,
      schema: {
        tags: ['users'],
        summary: 'List the access tokens of a user',
        params: IdParams,
        response: { 200: Type.Array(AccessTokenSchema), '4xx': ErrorSchema },
      },
    },
    (request) => {
      const user = accounts.getUser(request.params.id);
      return accounts.listAccessTokens(user.id).map((token) => toAccessToken(token, user, accounts));
    },
  );

  app.delete(
    '/users/:id/tokens/:tokenId',
    {
      config,
      schema: {
        tags: ['users'],
        summary: 'Revoke an access token of a user',
        params: UserTokenParams,
        response: { 204: Type.Null(), '4xx': ErrorSchema },
      },
    },
    (request, reply) => {
      accounts.revokeTokenOf(requireAuth(request), request.params.id, request.params.tokenId);
      reply.code(204).send(null);
    },
  );

  // --- Roles

  app.get(
    '/roles',
    {
      config,
      schema: {
        tags: ['users'],
        summary: 'List roles and their permissions',
        response: { 200: Type.Array(RoleSchema), '4xx': ErrorSchema },
      },
    },
    (request) => accounts.listRoles().map((role) => toRole(role, accounts, requireAuth(request))),
  );

  app.post(
    '/roles',
    {
      config,
      schema: {
        tags: ['users'],
        summary: 'Create a role',
        description:
          'Refused with `exceeds_own_rights` when it has a permission you do not hold, and with ' +
          '`role_name_taken` when another role has this name.',
        body: CreateRoleBody,
        response: { 201: RoleSchema, '4xx': ErrorSchema },
      },
    },
    (request, reply) => {
      const auth = requireAuth(request);
      const role = accounts.createRole(auth, request.body);
      reply.code(201);
      return toRole(role, accounts, auth);
    },
  );

  app.patch(
    '/roles/:id',
    {
      config,
      schema: {
        tags: ['users'],
        summary: 'Rename a role, or change its permissions',
        description:
          'Applies at once to every account that has it. A provided role cannot be changed (`provided_role`). ' +
          'Refused with `exceeds_own_rights` when it has, or would have, a permission you do not hold.',
        params: IdParams,
        body: UpdateRoleBody,
        response: { 200: RoleSchema, '4xx': ErrorSchema },
      },
    },
    (request) => {
      const auth = requireAuth(request);
      return toRole(accounts.updateRole(auth, request.params.id, request.body), accounts, auth);
    },
  );

  app.delete(
    '/roles/:id',
    {
      config,
      schema: {
        tags: ['users'],
        summary: 'Delete a role that no account has',
        description: 'Refused with `role_in_use` or `provided_role`.',
        params: IdParams,
        response: { 204: Type.Null(), '4xx': ErrorSchema },
      },
    },
    (request, reply) => {
      accounts.deleteRole(requireAuth(request), request.params.id);
      reply.code(204).send(null);
    },
  );
}
