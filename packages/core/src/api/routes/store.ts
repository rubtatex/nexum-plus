import type { FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import type { Auth } from '../../access/accounts.ts';
import { requireAuth } from '../../access/guard.ts';
import type { ApiContext, App } from '../context.ts';
import { ApiError } from '../errors.ts';
import { ErrorSchema, IdParams } from '../schemas.ts';
import { toStore, toStoreIntegration, toStorePreview } from '../serialize.ts';
import {
  ConfirmPreviewBody,
  GoBackBody,
  RemoveQuery,
  StoreIntegrationSchema,
  StorePreviewBody,
  StorePreviewSchema,
  StoreSchema,
  UpdateStoreSettingsBody,
} from '../store-schemas.ts';

/** What changes something needs `integrations.install`, which an access token never gives: see the guard. */
export function registerStoreRoutes(app: App, { store }: ApiContext): void {
  const tags = ['store'];
  const view = { access: 'integrations.manage' } as const;
  const install = { access: 'integrations.install' } as const;
  const errors = { '4xx': ErrorSchema, '5xx': ErrorSchema };

  app.get(
    '/store',
    {
      config: view,
      schema: {
        tags,
        summary: 'List every integration: official, installed, and in the list of community integrations',
        description:
          'Answers at once with what is known. When that is more than an hour old, GitHub is asked in the background and the ' +
          'topic `store` follows. The list stays there without the internet.',
        response: { 200: StoreSchema, '4xx': ErrorSchema },
      },
    },
    () => toStore(store.read()),
  );

  app.post(
    '/store/check',
    {
      config: install,
      schema: {
        tags,
        summary: 'Ask GitHub now for the list and for later versions',
        description: 'Answers at once: the topic `store` tells the end. Does nothing while GitHub asks to wait.',
        response: { 202: StoreSchema, '4xx': ErrorSchema },
      },
    },
    (request, reply) => {
      requireReader(request);
      reply.code(202);
      return toStore(store.check());
    },
  );

  app.patch(
    '/store/settings',
    {
      config: install,
      schema: {
        tags,
        summary: 'Choose whether the server looks for later versions once a day',
        description: 'It only does while a community integration is installed, and never installs anything by itself.',
        body: UpdateStoreSettingsBody,
        response: { 200: StoreSchema, '4xx': ErrorSchema },
      },
    },
    (request) => {
      requireReader(request);
      return toStore(store.setAutomatic(request.body.automaticCheck));
    },
  );

  app.post(
    '/store/previews',
    {
      config: install,
      schema: {
        tags,
        summary: 'Download the latest release of an integration and tell what it is, without installing it',
        description:
          'The first of two steps: nothing of it is run. It is kept for 15 minutes, for whoever asked. Takes as long as the ' +
          'download, whose progress is in the topic `store`. Errors: `invalid_repository` (400); `unknown_integration`, ' +
          '`unknown_repository`, which also stands for a private one (404); `no_release`, `no_archive`, `several_archives`, ' +
          '`repository_moved`, `already_installed`, `older_version`, `other_repository`, `official_integration`, `store_busy`, ' +
          '`operation_in_progress` (409); `bad_archive`, `too_large`, `files_missing`, `bad_manifest`, `incompatible_sdk`, ' +
          '`reserved_id`, `id_mismatch`, `version_mismatch`, `digest_mismatch` (422); `github_unreachable`, ' +
          '`address_not_allowed` (502); `rate_limited` (503).',
        body: StorePreviewBody,
        response: { 201: StorePreviewSchema, ...errors },
      },
    },
    async (request, reply) => {
      const preview = await store.preview(requireReader(request), request.body);
      reply.code(201);
      return toStorePreview(preview);
    },
  );

  app.post(
    '/store/previews/:id/confirm',
    {
      config: install,
      schema: {
        tags,
        summary: 'Install or update to what a preview showed',
        description:
          'A new integration is installed disabled. An update of one in use stops its devices, then sets its entries up with the ' +
          'new version. If that does not work, the present version is back and the answer is `update_failed` (502). Other ' +
          'errors: `unknown_preview` (404), `preview_mismatch`, `store_changed`, `operation_in_progress` (409), ' +
          '`device_not_allowed` (403) for someone restricted to certain devices.',
        params: IdParams,
        body: ConfirmPreviewBody,
        response: { 200: StoreIntegrationSchema, ...errors },
      },
    },
    async (request) =>
      toStoreIntegration(await store.confirm(requireReader(request), request.params.id, request.body.sha256)),
  );

  app.delete(
    '/store/previews/:id',
    {
      config: install,
      schema: {
        tags,
        summary: 'Forget a preview',
        params: IdParams,
        response: { 204: Type.Null(), '4xx': ErrorSchema },
      },
    },
    async (request, reply) => {
      await store.cancelPreview(requireReader(request), request.params.id);
      reply.code(204);
      return null;
    },
  );

  app.post(
    '/store/integrations/:id/go-back',
    {
      config: install,
      schema: {
        tags,
        summary: 'Return to the version that was there before',
        description:
          'Needs no internet. The version left becomes the previous one in turn. Same course as an update: `go_back_failed` ' +
          '(502) when it does not work, and the present version stays. Also `no_previous_version` (409) when `version` is not ' +
          'the one kept.',
        params: IdParams,
        body: GoBackBody,
        response: { 200: StoreIntegrationSchema, ...errors },
      },
    },
    async (request) =>
      toStoreIntegration(await store.goBack(requireReader(request), request.params.id, request.body.version)),
  );

  app.delete(
    '/store/integrations/:id',
    {
      config: install,
      schema: {
        tags,
        summary: 'Remove a community integration',
        description:
          'Its devices are made safe, then hidden as when it is disabled. Errors: `unknown_integration` (404), ' +
          '`official_integration`, `operation_in_progress` (409), `device_not_allowed` (403).',
        params: IdParams,
        querystring: RemoveQuery,
        response: { 200: StoreSchema, ...errors },
      },
    },
    async (request) => {
      const forgetsEntries = request.query.entries === 'forget';
      return toStore(await store.remove(requireReader(request), request.params.id, { forgetsEntries }));
    },
  );
}

/** Every answer shows the integrations. */
function requireReader(request: FastifyRequest): Auth {
  const auth = requireAuth(request);
  if (!auth.permissions.has('integrations.manage')) {
    throw new ApiError(403, 'forbidden', 'Needs the permission integrations.manage');
  }
  return auth;
}
