import type { ApiContext, App } from '../context.ts';
import { TranslationParams, TranslationsSchema } from '../integration-schemas.ts';
import { ErrorSchema } from '../schemas.ts';

export function registerTranslationRoutes(app: App, { translations }: ApiContext): void {
  app.get(
    '/translations/:language',
    {
      config: { access: 'devices.view' },
      schema: {
        tags: ['integrations'],
        summary: 'Get the texts of integrations in a language',
        description:
          'By integration id, then by English text: names, groups and options of devices, the catalogue, and ' +
          'config flows. The rest of the API always gives the English text, which stands for whatever is ' +
          'missing here. A text with `{words}` in braces covers every text that has anything in their place.',
        params: TranslationParams,
        response: { 200: TranslationsSchema, '4xx': ErrorSchema },
      },
    },
    (request) => translations.get(request.params.language),
  );
}
