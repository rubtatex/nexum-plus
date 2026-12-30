import { requireAuth } from '../../access/guard.ts';
import type { ApiContext, App } from '../context.ts';
import { SafetySchema } from '../device-schemas.ts';
import { ErrorSchema } from '../schemas.ts';

export function registerSafetyRoutes(app: App, { generalStop }: ApiContext): void {
  const response = { 200: SafetySchema, '4xx': ErrorSchema };

  app.get(
    '/safety',
    {
      config: { access: 'safety.stop' },
      schema: { tags: ['safety'], summary: 'Tell whether everything is stopped', response },
    },
    () => generalStop.state,
  );

  app.post(
    '/safety/stop',
    {
      config: { access: 'safety.stop' },
      schema: {
        tags: ['safety'],
        summary: 'Stop everything',
        description:
          'Brings every device to its safe values and refuses commands until released. Answers once every ' +
          'device answered or had its time (3 seconds at most), with the outcome of each. A lock left as it is by ' +
          'choice is in `kept`, and counts as done. Can be repeated.',
        response,
      },
    },
    (request) => generalStop.stop(requireAuth(request)),
  );

  app.post(
    '/safety/release',
    {
      config: { access: 'safety.release' },
      schema: {
        tags: ['safety'],
        summary: 'Accept commands again',
        description: 'No value is restored. Refused with `stop_in_progress` while devices are being stopped.',
        response,
      },
    },
    (request) => generalStop.release(requireAuth(request)),
  );
}
