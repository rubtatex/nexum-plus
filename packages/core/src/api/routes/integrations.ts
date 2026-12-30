import { Type } from 'typebox';
import { requireConfigurable } from '../../access/command-rights.ts';
import { requireAuth } from '../../access/guard.ts';
import type { ApiContext, App } from '../context.ts';
import {
  EntrySchema,
  FlowSchema,
  IntegrationSchema,
  StartFlowBody,
  SubmitFlowBody,
  UpdateIntegrationBody,
} from '../integration-schemas.ts';
import { ErrorSchema, IdParams } from '../schemas.ts';
import { toEntry, toFlow, toIntegration } from '../serialize.ts';

export function registerIntegrationRoutes(app: App, { integrations, flows }: ApiContext): void {
  const config = { access: 'integrations.manage' } as const;
  const tags = ['integrations'];

  app.get(
    '/integrations',
    {
      config,
      schema: {
        tags,
        summary: 'List integrations, enabled or not',
        response: { 200: Type.Array(IntegrationSchema), '4xx': ErrorSchema },
      },
    },
    () => integrations.list().map(toIntegration),
  );

  app.patch(
    '/integrations/:id',
    {
      config,
      schema: {
        tags,
        summary: 'Enable or disable an integration',
        description:
          'Enabling loads its code and sets its entries up; `error` tells when it could not be loaded. ' +
          'Disabling brings its devices to their safe values, then hides them. They keep their id, name and limits. ' +
          'Someone restricted to certain devices cannot disable what others depend on (`device_not_allowed`); the ' +
          'same goes for reloading or removing an entry.',
        params: IdParams,
        body: UpdateIntegrationBody,
        response: { 200: IntegrationSchema, '4xx': ErrorSchema },
      },
    },
    async (request) => {
      const { id } = request.params;
      const { enabled } = request.body;
      if (!enabled) requireConfigurable(requireAuth(request), integrations.deviceIdsOf({ integration: id }));
      return toIntegration(await integrations.setEnabled(id, enabled));
    },
  );

  // --- Entries

  app.get(
    '/entries',
    {
      config,
      schema: {
        tags,
        summary: 'List configured entries',
        response: { 200: Type.Array(EntrySchema), '4xx': ErrorSchema },
      },
    },
    () => integrations.listEntries().map(toEntry),
  );

  app.post(
    '/entries/:id/reload',
    {
      config,
      schema: {
        tags,
        summary: 'Set an entry up again',
        params: IdParams,
        response: { 200: EntrySchema, '4xx': ErrorSchema, '5xx': ErrorSchema },
      },
    },
    async (request) => {
      const { id } = request.params;
      requireConfigurable(requireAuth(request), integrations.deviceIdsOf({ entry: id }));
      return toEntry(await integrations.reloadEntry(id));
    },
  );

  app.delete(
    '/entries/:id',
    {
      config,
      schema: {
        tags,
        summary: 'Remove an entry and all its devices',
        params: IdParams,
        response: { 204: Type.Null(), '4xx': ErrorSchema },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      requireConfigurable(requireAuth(request), integrations.deviceIdsOf({ entry: id }));
      await integrations.removeEntry(id);
      reply.code(204);
      return null;
    },
  );

  // --- Config flows

  const flowResponse = { 200: FlowSchema, '4xx': ErrorSchema, '5xx': ErrorSchema };

  app.post(
    '/flows',
    {
      config,
      schema: {
        tags,
        summary: 'Start configuring an integration',
        description:
          'Answers with the first step. A flow lives in memory: it is lost after 15 minutes without an ' +
          'answer or when the server restarts. Refused with `integration_disabled` when it is not enabled.',
        body: StartFlowBody,
        response: flowResponse,
      },
    },
    async (request) => toFlow(await flows.start(request.body.integration, request.body.discovered)),
  );

  app.get(
    '/flows/:id',
    {
      config,
      schema: { tags, summary: 'Get the current step of a flow', params: IdParams, response: flowResponse },
    },
    (request) => toFlow(flows.get(request.params.id)),
  );

  app.post(
    '/flows/:id',
    {
      config,
      schema: {
        tags,
        summary: 'Answer the current step of a flow',
        description:
          'Answers with the next step, the same one with `errors`, or the end of the flow (`created`, ' +
          '`aborted`). After `flow_failed` the flow is still at the same step and can be retried.',
        params: IdParams,
        body: SubmitFlowBody,
        response: flowResponse,
      },
    },
    async (request) => toFlow(await flows.submit(request.params.id, request.body.step, request.body.values)),
  );

  app.delete(
    '/flows/:id',
    {
      config,
      schema: {
        tags,
        summary: 'Cancel a flow',
        params: IdParams,
        response: { 204: Type.Null(), '4xx': ErrorSchema },
      },
    },
    (request, reply) => {
      flows.cancel(request.params.id);
      reply.code(204).send(null);
    },
  );
}
