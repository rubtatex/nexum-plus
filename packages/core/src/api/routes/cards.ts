import { Type } from 'typebox';
import { ApiError } from '../errors.ts';
import type { ApiContext, App } from '../context.ts';
import { CardModuleParams, CardModuleQuery } from '../dashboard-schemas.ts';
import { ErrorSchema } from '../schemas.ts';

export function registerCardRoutes(app: App, { cards, integrations }: ApiContext): void {
  app.get(
    '/integrations/:id/cards/:card',
    {
      config: { access: 'devices.view' },
      schema: {
        tags: ['integrations'],
        summary: 'Get the JavaScript module of a custom card',
        description:
          'Use the address given by `module` in the `cards` of a device: with the present `version`, the answer is ' +
          'cached for good. Errors: `unknown_integration`, `integration_disabled` (409), `unknown_card`, ' +
          '`card_file_missing`.',
        params: CardModuleParams,
        querystring: CardModuleQuery,
        response: {
          200: { description: 'A JavaScript module', content: { 'text/javascript': { schema: Type.String() } } },
          '4xx': ErrorSchema,
        },
      },
    },
    async (request, reply) => {
      const { id, card } = request.params;
      if (!integrations.get(id).enabled) {
        throw new ApiError(409, 'integration_disabled', 'The cards of a disabled integration are not served');
      }
      const module = await cards.readModule(id, card);
      const isCurrent = request.query.version === cards.versionOf(id);
      return reply
        .header('content-type', 'text/javascript; charset=utf-8')
        .header('cache-control', isCurrent ? 'private, max-age=31536000, immutable' : 'no-cache')
        // For whoever opens it as anything but a module of the interface, whose own policy then applies.
        .header('content-security-policy', "default-src 'none'")
        .send(module as never);
    },
  );
}
