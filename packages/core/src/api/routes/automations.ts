import type { FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import type { Auth } from '../../access/accounts.ts';
import { requireAuth } from '../../access/guard.ts';
import type { TopicState } from '../../state/topic-state.ts';
import {
  AutomationCheckBody,
  AutomationCheckSchema,
  AutomationContentBody,
  AutomationDetailsSchema,
  AutomationLogSchema,
  AutomationParams,
  AutomationRoleSchema,
  AutomationSchema,
  AutomationStateSchema,
  CreateAutomationBody,
  DetachBody,
  GiveBackBody,
  StartAutomationBody,
  UpdateAutomationBody,
} from '../automation-schemas.ts';
import type { ApiContext, App } from '../context.ts';
import { ApiError } from '../errors.ts';
import { AUTOMATION_LIMITS } from '../limits.ts';
import { ErrorSchema } from '../schemas.ts';

export function registerAutomationRoutes(app: App, { automations }: ApiContext): void {
  const tags = ['automations'];
  const view = { access: 'devices.view' } as const;
  const manage = { access: 'automations.manage' } as const;
  const start = { access: 'automations.start' } as const;
  const refusals = 'Refused with `invalid_automation` and `problems` when something is wrong, what the caller may not drive included.';

  app.get(
    '/automations',
    {
      config: view,
      schema: {
        tags,
        summary: 'List the automations',
        description: 'From the oldest. The essential is live in the topic `automations`.',
        response: { 200: Type.Array(AutomationSchema), '4xx': ErrorSchema },
      },
    },
    (request) => automations.list(requireAuth(request)),
  );

  app.get(
    '/automations/:id',
    {
      config: view,
      schema: {
        tags,
        summary: 'Get an automation',
        description: 'With its content for whoever holds `automations.manage`.',
        params: AutomationParams,
        response: { 200: AutomationDetailsSchema, '4xx': ErrorSchema },
      },
    },
    (request) => automations.get(requireAuth(request), request.params.id),
  );

  app.post(
    '/automations',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Create an automation',
        description:
          'Its id is made of its name. It acts with the rights of the caller, and of the access token used if any: a copy ' +
          `is one more automation of whoever makes it. ${refusals} Also \`too_many_automations\` beyond ` +
          `${AUTOMATION_LIMITS.automations}, and \`unknown_role\`.`,
        body: CreateAutomationBody,
        response: { 201: AutomationDetailsSchema, '4xx': ErrorSchema },
      },
    },
    (request, reply) => {
      const auth = requireReader(request);
      const created = automations.create(auth, request.body);
      reply.code(201);
      return created;
    },
  );

  app.put(
    '/automations/:id/content',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Save the content of an automation, and become its owner',
        description:
          'From then on it has the rights of the caller, even if the text is the same. It is stopped if it was running. ' +
          `Refused with \`content_changed\` (409) when it is no longer at the \`revision\` given. ${refusals}`,
        params: AutomationParams,
        body: AutomationContentBody,
        response: { 200: AutomationDetailsSchema, '4xx': ErrorSchema },
      },
    },
    (request) => {
      const { revision, ...sent } = request.body;
      return automations.setContent(requireReader(request), request.params.id, revision, sent);
    },
  );

  app.post(
    '/automations/:id/detach',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Cut an automation from the blueprints it uses, and become its owner',
        description:
          'What they say becomes its own content, for good, and is saved as any content: with the rights of the caller, and stopping it. ' +
          `Errors: \`not_linked\`, \`cannot_detach\` when it cannot be read with its blueprints, \`content_changed\`. ${refusals}`,
        params: AutomationParams,
        body: DetachBody,
        response: { 200: AutomationDetailsSchema, '4xx': ErrorSchema },
      },
    },
    (request) => automations.detach(requireReader(request), request.params.id, request.body.revision),
  );

  app.patch(
    '/automations/:id',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Change the name, the icon, who may start it, or enable it',
        description:
          'Its owner stays the same. Letting more roles start it is refused with `exceeds_own_rights` unless the caller may ' +
          'do everything its owner may do with devices, and so is enabling one that the caller may not start. Disabling it ' +
          'stops it. Also `owner_unavailable`, `unknown_role`.',
        params: AutomationParams,
        body: UpdateAutomationBody,
        response: { 200: AutomationDetailsSchema, '4xx': ErrorSchema },
      },
    },
    (request) => automations.update(requireReader(request), request.params.id, request.body),
  );

  app.delete(
    '/automations/:id',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Delete an automation',
        description: 'It is stopped if it was running. Its name may give the same id again.',
        params: AutomationParams,
        response: { 204: Type.Null(), '4xx': ErrorSchema },
      },
    },
    (request, reply) => {
      automations.delete(requireAuth(request), request.params.id);
      reply.code(204).send(null);
    },
  );

  app.post(
    '/automation-check',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Check a content without saving it',
        description: 'Tells what saving it would tell the caller, and turns the text into the content and back. Runs nothing.',
        body: AutomationCheckBody,
        response: { 200: AutomationCheckSchema, '4xx': ErrorSchema },
      },
    },
    (request) => {
      const { automation, base, ...sent } = request.body;
      return automations.check(requireReader(request), sent, automation, base);
    },
  );

  app.get(
    '/automation-roles',
    {
      config: manage,
      schema: {
        tags,
        summary: 'List the roles that can be let start an automation',
        description: 'Only their names: what they may do is in `/roles`, for whoever manages users.',
        response: { 200: Type.Array(AutomationRoleSchema), '4xx': ErrorSchema },
      },
    },
    () => automations.listRoles(),
  );

  app.post(
    '/automations/:id/start',
    {
      config: start,
      schema: {
        tags,
        summary: 'Start an automation',
        description:
          'Answers at once: the rest is in the topic `automation/<id>`. It acts with the rights of its owner, not of the ' +
          'caller. Refused with what `startRefusal` says, `already_running` unless it restarts, `content_changed`, ' +
          `\`general_stop_active\`, \`too_many_runs\` beyond ${AUTOMATION_LIMITS.runs} at once and \`too_many_scripts\` beyond ` +
          `${AUTOMATION_LIMITS.scripts}.`,
        params: AutomationParams,
        body: StartAutomationBody,
        response: { 200: AutomationStateSchema, '4xx': ErrorSchema },
      },
    },
    (request) => {
      const auth = requireAuth(request);
      return toSeen(auth, automations.startBy(auth, request.params.id, request.body.revision));
    },
  );

  app.post(
    '/automations/:id/stop',
    {
      config: { access: 'signed-in' },
      schema: {
        tags,
        summary: 'Stop an automation',
        description:
          'What it had set goes back to its safe value, except what was taken from it and the locks that a general stop ' +
          'leaves closed. For whoever holds `automations.start`, `automations.manage` or `safety.stop`. Does nothing when ' +
          'it does not run.',
        params: AutomationParams,
        response: { 200: AutomationStateSchema, '4xx': ErrorSchema },
      },
    },
    (request) => {
      const auth = requireAuth(request);
      return toSeen(auth, automations.stopBy(auth, request.params.id));
    },
  );

  app.post(
    '/automations/:id/give-back',
    {
      config: start,
      schema: {
        tags,
        summary: 'Give a running automation back a capability that was taken from it',
        description:
          'It writes to it again from the next action that does. For whoever may start it. Errors: `not_running`, `not_taken`.',
        params: AutomationParams,
        body: GiveBackBody,
        response: { 200: AutomationStateSchema, '4xx': ErrorSchema },
      },
    },
    (request) => {
      const auth = requireAuth(request);
      return toSeen(auth, automations.giveBack(auth, request.params.id, request.body.device, request.body.capability));
    },
  );

  app.get(
    '/automations/:id/state',
    {
      config: view,
      schema: {
        tags,
        summary: 'Tell what an automation is doing',
        description: 'The present of the topic `automation/<id>`, for a client without a WebSocket.',
        params: AutomationParams,
        response: { 200: AutomationStateSchema, '4xx': ErrorSchema },
      },
    },
    (request) => automations.stateOf(request.params.id),
  );

  app.get(
    '/automations/:id/log',
    {
      config: view,
      schema: {
        tags,
        summary: 'Read the last lines of the log of an automation',
        description: `Up to ${AUTOMATION_LIMITS.logLines}, from the oldest. Kept in memory only. The last ones are live in the topic \`automation/<id>\`.`,
        params: AutomationParams,
        response: { 200: AutomationLogSchema, '4xx': ErrorSchema },
      },
    },
    (request) => [...automations.logOf(request.params.id)],
  );
}

/** Empty for whoever may act on an automation without seeing devices: it tells their values. */
const toSeen = (auth: Auth, state: TopicState): TopicState => (auth.permissions.has('devices.view') ? state : {});

/** What is written names devices, and what one may change is of no use to who may not see it. */
export function requireReader(request: FastifyRequest): Auth {
  const auth = requireAuth(request);
  if (!auth.permissions.has('devices.view')) throw new ApiError(403, 'forbidden', 'Needs the permission devices.view');
  return auth;
}
