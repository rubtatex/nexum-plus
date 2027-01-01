import { Type } from 'typebox';
import { requireAuth } from '../../access/guard.ts';
import {
  BlueprintChangesSchema,
  BlueprintCompareBody,
  BlueprintDetailsSchema,
  BlueprintParams,
  BlueprintPreviewBody,
  BlueprintPreviewSchema,
  BlueprintSchema,
  CreateBlueprintBody,
  DeleteBlueprintQuery,
  ImportBlueprintBody,
  UpdateBlueprintBody,
} from '../blueprint-schemas.ts';
import type { ApiContext, App } from '../context.ts';
import { ApiError } from '../errors.ts';
import { AUTOMATION_LIMITS, BLUEPRINT_LIMITS } from '../limits.ts';
import { ErrorSchema } from '../schemas.ts';
import { requireReader } from './automations.ts';

export function registerBlueprintRoutes(app: App, { blueprints }: ApiContext): void {
  const tags = ['blueprints'];
  const config = { access: 'automations.manage' } as const;
  const errors = { '4xx': ErrorSchema, '5xx': ErrorSchema };
  const refusals = 'Refused with `invalid_blueprint` and `problems` when something is wrong with it.';
  const outside =
    `Reads one file from GitHub, and nothing from anywhere else: ${AUTOMATION_LIMITS.textBytes / 1024} KB at most, and no redirection. ` +
    'Errors: `invalid_address`, `address_not_github`, `unknown_file`, `text_too_long`, `not_a_text`, `repository_moved`, `github_unreachable`, `rate_limited`.';

  app.get(
    '/blueprints',
    { config, schema: { tags, summary: 'List the blueprints', description: 'From the oldest.', response: { 200: Type.Array(BlueprintSchema), ...errors } } },
    (request) => {
      requireReader(request);
      return blueprints.list();
    },
  );

  app.get(
    '/blueprints/:id',
    { config, schema: { tags, summary: 'Get a blueprint, with its text', params: BlueprintParams, response: { 200: BlueprintDetailsSchema, ...errors } } },
    (request) => {
      requireReader(request);
      return blueprints.get(request.params.id);
    },
  );

  app.post(
    '/blueprint-previews',
    {
      config,
      schema: {
        tags,
        summary: 'Read a blueprint without keeping it',
        description: `From a text, or from an address. ${outside}`,
        body: BlueprintPreviewBody,
        response: { 200: BlueprintPreviewSchema, ...errors },
      },
    },
    (request) => {
      requireReader(request);
      return blueprints.preview(request.body);
    },
  );

  app.post(
    '/blueprints',
    {
      config,
      schema: {
        tags,
        summary: 'Keep a blueprint, from its text',
        description: `Its id is made of its name. ${refusals} Also \`too_many_blueprints\` beyond ${BLUEPRINT_LIMITS.blueprints}.`,
        body: CreateBlueprintBody,
        response: { 201: BlueprintDetailsSchema, ...errors },
      },
    },
    (request, reply) => {
      const created = blueprints.create(requireReader(request), request.body.text);
      reply.code(201);
      return created;
    },
  );

  app.post(
    '/blueprint-imports',
    {
      config,
      schema: {
        tags,
        summary: 'Keep a blueprint, from its address',
        description: `Refused with \`content_changed\` when what is there no longer has the \`hash\` that a preview gave. ${refusals} ${outside}`,
        body: ImportBlueprintBody,
        response: { 201: BlueprintDetailsSchema, ...errors },
      },
    },
    async (request, reply) => {
      const created = await blueprints.import(requireReader(request), request.body.address, request.body.hash);
      reply.code(201);
      return created;
    },
  );

  app.post(
    '/blueprints/:id/compare',
    {
      config,
      schema: {
        tags,
        summary: 'Tell what another version of a blueprint would change',
        description:
          'The text given or, without one, what is now at its address (`no_source` when it has none). Changes nothing: the automations ' +
          `listed are those that would be saved again. ${outside}`,
        params: BlueprintParams,
        body: BlueprintCompareBody,
        response: { 200: BlueprintChangesSchema, ...errors },
      },
    },
    (request) => blueprints.compare(requireReader(request), request.params.id, request.body.text),
  );

  app.put(
    '/blueprints/:id',
    {
      config,
      schema: {
        tags,
        summary: 'Change a blueprint, and save every automation that uses it',
        description:
          'Each of them then has the rights of the caller and is stopped if it was running. One that is no longer right is kept and does not ' +
          'start until it is corrected. A `text` cuts it from the address it came from. Refused with `content_changed` when it is no longer at ' +
          `the \`revision\` given, or its address no longer has the \`hash\` given. ${refusals} It keeps its kind.`,
        params: BlueprintParams,
        body: UpdateBlueprintBody,
        response: { 200: BlueprintDetailsSchema, ...errors },
      },
    },
    async (request) => {
      const auth = requireReader(request);
      const { revision, text, hash } = request.body;
      if ((text === undefined) === (hash === undefined)) throw new ApiError(400, 'invalid_request', 'Send either a text or a hash');
      if (text !== undefined) return blueprints.setText(auth, request.params.id, revision, text);
      return blueprints.takeNewVersion(auth, request.params.id, revision, hash!);
    },
  );

  app.delete(
    '/blueprints/:id',
    {
      config,
      schema: {
        tags,
        summary: 'Delete a blueprint',
        description:
          'Refused with `blueprint_in_use`, and the automations in `blockers`, while some use it. With `automations=detach` they first keep what it ' +
          'says as their own, which saves each of them with the rights of the caller: all of them, or none with `cannot_detach`.',
        params: BlueprintParams,
        querystring: DeleteBlueprintQuery,
        response: { 204: Type.Null(), ...errors },
      },
    },
    (request, reply) => {
      const isDetaching = request.query.automations === 'detach';
      blueprints.delete(isDetaching ? requireReader(request) : requireAuth(request), request.params.id, isDetaching);
      reply.code(204).send(null);
    },
  );
}
