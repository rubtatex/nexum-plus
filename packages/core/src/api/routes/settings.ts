import type { AddressInfo } from 'node:net';
import type { ApiContext, App } from '../context.ts';
import type { SetupSteps } from '../../system/settings.ts';
import {
  ErrorSchema,
  NetworkNameSchema,
  SettingsSchema,
  SetupSchema,
  UpdateNetworkNameBody,
  UpdateSettingsBody,
  UpdateSetupBody,
} from '../schemas.ts';

export function registerSettingsRoutes(app: App, { settings, networkName }: ApiContext): void {
  const readNetworkName = () => {
    const { enabled, name } = settings.readNetworkName();
    const { state, host } = networkName.status;
    const port = (app.server.address() as AddressInfo | null)?.port ?? 80;
    return { enabled, name, state, host, url: host && `http://${host}${port === 80 ? '' : `:${port}`}` };
  };

  app.get(
    '/settings',
    {
      config: { access: 'signed-in' },
      schema: {
        tags: ['settings'],
        summary: 'Get the settings of the installation',
        response: { 200: SettingsSchema, '4xx': ErrorSchema },
      },
    },
    () => settings.read(),
  );

  app.patch(
    '/settings',
    {
      config: { access: 'system.manage' },
      schema: {
        tags: ['settings'],
        summary: 'Change the settings of the installation',
        body: UpdateSettingsBody,
        response: { 200: SettingsSchema, '4xx': ErrorSchema },
      },
    },
    (request) => settings.update(request.body),
  );

  app.get(
    '/settings/network-name',
    {
      config: { access: 'system.manage' },
      schema: {
        tags: ['settings'],
        summary: 'Get the name of the server on the local network',
        response: { 200: NetworkNameSchema, '4xx': ErrorSchema },
      },
    },
    readNetworkName,
  );

  app.patch(
    '/settings/network-name',
    {
      config: { access: 'system.manage' },
      schema: {
        tags: ['settings'],
        summary: 'Change the name of the server on the local network, or turn it off',
        description:
          'The former name is released at once, and no longer accepted in requests. Answers once it is known which name is held, ' +
          'a few seconds later at most: when another machine has the one wanted, `-2` to `-9` are tried.',
        body: UpdateNetworkNameBody,
        response: { 200: NetworkNameSchema, '4xx': ErrorSchema },
      },
    },
    async (request) => {
      await networkName.update(request.body);
      return readNetworkName();
    },
  );

  app.get(
    '/setup',
    {
      config: { access: 'system.manage' },
      schema: {
        tags: ['settings'],
        summary: 'Tell how far the guided setup went',
        description:
          'The steps that follow the creation of the administrator (`/onboarding`). They belong to the ' +
          'installation, not to a user.',
        response: { 200: SetupSchema, '4xx': ErrorSchema },
      },
    },
    () => toSetup(settings.readSetup()),
  );

  app.patch(
    '/setup',
    {
      config: { access: 'system.manage' },
      schema: {
        tags: ['settings'],
        summary: 'Mark steps of the guided setup as done, skipped or pending',
        body: UpdateSetupBody,
        response: { 200: SetupSchema, '4xx': ErrorSchema },
      },
    },
    (request) => toSetup(settings.updateSetup(request.body)),
  );
}

function toSetup(steps: SetupSteps) {
  return { finished: Object.values(steps).every((state) => state !== 'pending'), ...steps };
}
