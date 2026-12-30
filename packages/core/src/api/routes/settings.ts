import type { ApiContext, App } from '../context.ts';
import type { SetupSteps } from '../../system/settings.ts';
import { ErrorSchema, SettingsSchema, SetupSchema, UpdateSettingsBody, UpdateSetupBody } from '../schemas.ts';

export function registerSettingsRoutes(app: App, { settings }: ApiContext): void {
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
