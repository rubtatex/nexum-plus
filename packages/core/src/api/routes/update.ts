import type { FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import type { Auth } from '../../access/accounts.ts';
import { requireAuth } from '../../access/guard.ts';
import type { ApiContext, App } from '../context.ts';
import { ApiError } from '../errors.ts';
import { ErrorSchema, IdParams } from '../schemas.ts';
import { toReturnPreview, toUpdate, toUpdatePreview } from '../serialize.ts';
import {
  ConfirmUpdateBody,
  ReturnBody,
  ReturnPreviewSchema,
  UpdatePreviewBody,
  UpdatePreviewSchema,
  UpdateSchema,
  UpdateSettingsBody,
} from '../update-schemas.ts';

const BUSY =
  '`not_managed`: this server was not put here by the installer. `update_in_progress`. `store_busy`: an integration is being ' +
  'installed or removed';
const DRIVEN =
  '`device_in_use`: a device is being driven or an automation runs, listed in `blockers`. Nothing forces it: they have to stop, ' +
  'one by one or by a general stop';

/** What changes something needs `system.update`, which an access token never gives: see the guard. */
export function registerUpdateRoutes(app: App, { update }: ApiContext): void {
  const tags = ['update'];
  const change = { access: 'system.update' } as const;
  const errors = { '4xx': ErrorSchema, '5xx': ErrorSchema };

  app.get(
    '/system/update',
    {
      config: { access: 'system.view' },
      schema: {
        tags,
        summary: 'Get the version of the server, the latest one and what became of the last change',
        description: 'The topic `system/update` tells when to read it again.',
        response: { 200: UpdateSchema, '4xx': ErrorSchema },
      },
    },
    () => toUpdate(update.read()),
  );

  app.post(
    '/system/update/check',
    {
      config: change,
      schema: {
        tags,
        summary: 'Ask GitHub now for a later version',
        description:
          'Answers at once: the topic `system/update` tells the end. Does nothing while GitHub asks to wait, or within 10 seconds ' +
          'of the last check.',
        response: { 202: UpdateSchema, '4xx': ErrorSchema },
      },
    },
    (request, reply) => {
      requireReader(request);
      reply.code(202);
      return toUpdate(update.check());
    },
  );

  app.patch(
    '/system/update/settings',
    {
      config: change,
      schema: {
        tags,
        summary: 'Choose whether the server looks for a later version once a day',
        description: 'It asks GitHub for a public page and sends nothing about this server. Nothing is ever installed by itself.',
        body: UpdateSettingsBody,
        response: { 200: UpdateSchema, '4xx': ErrorSchema },
      },
    },
    (request) => {
      requireReader(request);
      return toUpdate(update.setAutomatic(request.body.automaticCheck));
    },
  );

  app.post(
    '/system/update/previews',
    {
      config: change,
      schema: {
        tags,
        summary: 'Download a later version and check it, without installing it',
        description:
          'The first of two steps. It is kept for 30 minutes, for whoever asked. Takes as long as the download, whose progress is in ' +
          `the topic \`system/update\`. Errors: ${BUSY}. \`not_later\`, \`no_release\`, \`installer_needed\`, ` +
          '`unsupported_architecture`, `too_old` with the `version` to install first (409); `unknown_repository` (404); ' +
          '`invalid_version` (400); `incomplete_release`, `bad_release`, `bad_archive`, `too_large`, `digest_mismatch`, ' +
          '`version_mismatch`, `wrong_architecture`, `not_runnable` (422); `disk_full` (507); `github_unreachable`, ' +
          '`address_not_allowed` (502); `rate_limited`, `server_stopping` (503).',
        body: UpdatePreviewBody,
        response: { 201: UpdatePreviewSchema, ...errors },
      },
    },
    async (request, reply) => {
      const preview = await update.preview(requireReader(request), request.body.version);
      reply.code(201);
      return toUpdatePreview(preview);
    },
  );

  app.post(
    '/system/update/previews/:id/confirm',
    {
      config: change,
      schema: {
        tags,
        summary: 'Install what a preview showed, and restart',
        description:
          'Answers, then restarts within a second: devices go to their safe values, the data is saved, and the new version starts. ' +
          `If it does not work the present one comes back by itself, with its data. Errors: ${BUSY}; ${DRIVEN}; ` +
          '`preview_mismatch` (409); `unknown_preview` (404); `disk_full` (507).',
        params: IdParams,
        body: ConfirmUpdateBody,
        response: { 202: UpdateSchema, ...errors },
      },
    },
    async (request, reply) => {
      const view = await update.confirm(requireReader(request), request.params.id, request.body.sha256);
      reply.code(202);
      return toUpdate(view);
    },
  );

  app.delete(
    '/system/update/previews/:id',
    {
      config: change,
      schema: { tags, summary: 'Forget a preview', params: IdParams, response: { 204: Type.Null(), '4xx': ErrorSchema } },
    },
    async (request, reply) => {
      await update.cancelPreview(requireReader(request), request.params.id);
      reply.code(204);
      return null;
    },
  );

  app.get(
    '/system/update/return',
    {
      config: change,
      schema: {
        tags,
        summary: 'Tell what returning to the previous version would lose',
        description: 'Errors: `not_managed`, `no_previous_version` (409).',
        response: { 200: ReturnPreviewSchema, ...errors },
      },
    },
    (request) => toReturnPreview(update.describeReturn(requireReader(request))),
  );

  app.post(
    '/system/update/return',
    {
      config: change,
      schema: {
        tags,
        summary: 'Return to the previous version, with the data it left',
        description:
          'Same course as an update. A general stop stays, and sessions ended since stay ended. Whoever signed in since has to sign in again, ' +
          'with the password of that time. Only one step back is kept. ' +
          `Errors: ${BUSY}; ${DRIVEN}; \`no_previous_version\` when \`version\` is not the one kept (409).`,
        body: ReturnBody,
        response: { 202: UpdateSchema, ...errors },
      },
    },
    (request, reply) => {
      const view = update.goBack(requireReader(request), request.body.version);
      reply.code(202);
      return toUpdate(view);
    },
  );

  app.post(
    '/system/update/outcome/read',
    {
      config: change,
      schema: {
        tags,
        summary: 'Note that what became of the last change was read',
        response: { 200: UpdateSchema, '4xx': ErrorSchema },
      },
    },
    (request) => {
      requireReader(request);
      return toUpdate(update.noteOutcomeRead());
    },
  );
}

/** Every answer shows the state of the server. */
function requireReader(request: FastifyRequest): Auth {
  const auth = requireAuth(request);
  if (!auth.permissions.has('system.view')) throw new ApiError(403, 'forbidden', 'Needs the permission system.view');
  return auth;
}
