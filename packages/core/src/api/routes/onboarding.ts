import type { ApiContext, App } from '../context.ts';
import { startBrowserSession } from '../browser-session.ts';
import { ErrorSchema, IdentitySchema, OnboardingBody, OnboardingStatusSchema } from '../schemas.ts';

export function registerOnboardingRoutes(app: App, { accounts, networkName }: ApiContext): void {
  app.get(
    '/onboarding',
    {
      config: { access: 'public' },
      schema: {
        tags: ['onboarding'],
        summary: 'Tell whether the first administrator must be created',
        description: 'Also gives the name of the server on the local network, which it announces there.',
        response: { 200: OnboardingStatusSchema, '4xx': ErrorSchema },
      },
    },
    () => ({ needed: accounts.needsOnboarding(), networkName: networkName.status }),
  );

  app.post(
    '/onboarding',
    {
      config: { access: 'public' },
      schema: {
        tags: ['onboarding'],
        summary: 'Create the first administrator and sign in',
        description: 'Refused with `already_onboarded` once a user exists.',
        body: OnboardingBody,
        response: { 201: IdentitySchema, '4xx': ErrorSchema },
      },
    },
    async (request, reply) => {
      const user = await accounts.onboard(request.body);
      reply.code(201);
      return startBrowserSession(request, reply, accounts.openSession(user));
    },
  );
}
