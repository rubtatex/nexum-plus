import type { FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import type { Auth } from '../../access/accounts.ts';
import { requireAuth } from '../../access/guard.ts';
import type { ApiContext, App } from '../context.ts';
import {
  CreateDashboardBody,
  DashboardOrderBody,
  DashboardParams,
  DashboardRoleSchema,
  DashboardSchema,
  DashboardSummarySchema,
  LayoutBody,
  OpeningDashboardBody,
  OpeningDashboardSchema,
  UpdateDashboardBody,
} from '../dashboard-schemas.ts';
import { ApiError } from '../errors.ts';
import { DASHBOARD_LIMITS } from '../limits.ts';
import { ErrorSchema } from '../schemas.ts';

export function registerDashboardRoutes(app: App, { dashboards }: ApiContext): void {
  const tags = ['dashboards'];
  const view = { access: 'devices.view' } as const;
  const edit = { access: 'dashboards.edit' } as const;

  app.get(
    '/dashboards',
    {
      config: view,
      schema: {
        tags,
        summary: 'List the dashboards shown to the caller, in order',
        description:
          'Those of their role, or all of them for an account that holds `dashboards.edit`, even through an access ' +
          'token that does not. Live in the topic `dashboards`.',
        response: { 200: Type.Array(DashboardSummarySchema), '4xx': ErrorSchema },
      },
    },
    (request) => dashboards.list(requireAuth(request)),
  );

  app.get(
    '/dashboards/:id',
    {
      config: view,
      schema: {
        tags,
        summary: 'Get a dashboard and what to draw',
        description:
          'An automatic one comes with the layout the server makes of the devices. What a layout names may be gone: ' +
          'the card or the item stays, and `missing` tells what is not there. `unknown_dashboard` also when it is ' +
          'not shown to the caller.',
        params: DashboardParams,
        response: { 200: DashboardSchema, '4xx': ErrorSchema },
      },
    },
    (request) => dashboards.get(requireAuth(request), request.params.id),
  );

  app.post(
    '/dashboards',
    {
      config: edit,
      schema: {
        tags,
        summary: 'Create a dashboard, empty or as a copy',
        description:
          'It comes last. Its id is made of its name. Errors: `too_many_dashboards` beyond ' +
          `${DASHBOARD_LIMITS.dashboards}, \`unknown_role\`, \`unknown_dashboard\` for \`copyOf\`.`,
        body: CreateDashboardBody,
        response: { 201: DashboardSchema, '4xx': ErrorSchema },
      },
    },
    (request, reply) => {
      requireReader(request);
      reply.code(201);
      return dashboards.create(request.body);
    },
  );

  app.patch(
    '/dashboards/:id',
    {
      config: edit,
      schema: {
        tags,
        summary: 'Change the name, the icon or the roles of a dashboard',
        description: 'Its id does not change. Errors: `unknown_role`.',
        params: DashboardParams,
        body: UpdateDashboardBody,
        response: { 200: DashboardSchema, '4xx': ErrorSchema },
      },
    },
    (request) => {
      requireReader(request);
      return dashboards.update(request.params.id, request.body);
    },
  );

  app.put(
    '/dashboards/:id/layout',
    {
      config: edit,
      schema: {
        tags,
        summary: 'Replace the layout of a dashboard, or make it automatic again',
        description:
          'Refused with `layout_changed` (409) when it is no longer at the `revision` given. What is named must ' +
          'exist: `unknown_device`, `unknown_capability`, `unknown_attribute`, `unknown_card`, `unknown_automation`; what the layout ' +
          'already named may stay even if it is gone. Also `too_many_cards`, beyond ' +
          `${DASHBOARD_LIMITS.cards} in all, and \`config_too_large\`. \`path\` in the error tells the place.`,
        params: DashboardParams,
        body: LayoutBody,
        response: { 200: DashboardSchema, '4xx': ErrorSchema },
      },
    },
    (request) => {
      requireReader(request);
      const { revision, sections } = request.body;
      return dashboards.setLayout(request.params.id, revision, sections);
    },
  );

  app.put(
    '/dashboards/order',
    {
      config: edit,
      schema: {
        tags,
        summary: 'Put the dashboards in another order',
        description: 'Refused with `dashboards_changed` (409) unless every dashboard is there, once.',
        body: DashboardOrderBody,
        response: { 200: Type.Array(DashboardSummarySchema), '4xx': ErrorSchema },
      },
    },
    (request) => {
      const auth = requireReader(request);
      dashboards.reorder(request.body.order);
      return dashboards.list(auth);
    },
  );

  app.delete(
    '/dashboards/:id',
    {
      config: edit,
      schema: {
        tags,
        summary: 'Delete a dashboard',
        description: 'Never the last one (`last_dashboard`). Accounts that open on it open on the first they see.',
        params: DashboardParams,
        response: { 204: Type.Null(), '4xx': ErrorSchema },
      },
    },
    (request, reply) => {
      requireReader(request);
      dashboards.delete(request.params.id);
      reply.code(204).send(null);
    },
  );

  app.get(
    '/dashboard-roles',
    {
      config: edit,
      schema: {
        tags,
        summary: 'List the roles a dashboard can be shown to',
        description: 'Only their names: what they may do is in `/roles`, for whoever manages users.',
        response: { 200: Type.Array(DashboardRoleSchema), '4xx': ErrorSchema },
      },
    },
    () => dashboards.listRoles(),
  );

  app.get(
    '/auth/opening-dashboard',
    {
      config: view,
      schema: {
        tags: ['auth'],
        summary: 'Tell which dashboard the current user opens on',
        description: '`opens` is live in the topic `dashboards`.',
        response: { 200: OpeningDashboardSchema, '4xx': ErrorSchema },
      },
    },
    (request) => dashboards.openingOf(requireAuth(request)),
  );

  app.put(
    '/auth/opening-dashboard',
    {
      config: { ...view, session: true },
      schema: {
        tags: ['auth'],
        summary: 'Choose the dashboard you open on',
        description: 'Null forgets the choice. Refused with `unknown_dashboard` when it is not shown to you.',
        body: OpeningDashboardBody,
        response: { 200: OpeningDashboardSchema, '4xx': ErrorSchema },
      },
    },
    (request) => dashboards.chooseOpening(requireAuth(request), request.body.dashboard),
  );
}

/** Every answer shows devices, and what one may change is of no use to who may not see it. */
function requireReader(request: FastifyRequest): Auth {
  const auth = requireAuth(request);
  if (!auth.permissions.has('devices.view')) throw new ApiError(403, 'forbidden', 'Needs the permission devices.view');
  return auth;
}
