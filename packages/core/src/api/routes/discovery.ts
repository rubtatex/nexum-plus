import type { ApiContext, App } from '../context.ts';
import { DiscoveryParams, DiscoverySchema, UpdateDiscoveryBody } from '../integration-schemas.ts';
import { ErrorSchema } from '../schemas.ts';

export function registerDiscoveryRoutes(app: App, { discovery }: ApiContext): void {
  const config = { access: 'integrations.manage' } as const;
  const response = { 200: DiscoverySchema, '4xx': ErrorSchema };

  app.get(
    '/discovery',
    {
      config,
      schema: {
        tags: ['integrations'],
        summary: 'List what the last scan found that an integration supports',
        description:
          'What no integration recognises is left out. Scanning only happens while someone subscribes to the topic `discovery`.',
        response,
      },
    },
    () => ({ scanning: discovery.isScanning, items: discovery.list() }),
  );

  app.patch(
    '/discovery/:id',
    {
      config,
      schema: {
        tags: ['integrations'],
        summary: 'Ignore something discovered, or no longer ignore it',
        params: DiscoveryParams,
        body: UpdateDiscoveryBody,
        response,
      },
    },
    (request) => ({
      items: discovery.setIgnored(request.params.id, request.body.ignored),
      scanning: discovery.isScanning,
    }),
  );
}
