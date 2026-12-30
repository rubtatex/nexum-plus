import type { App } from '../context.ts';
import { VERSION } from '../../version.ts';
import { ErrorSchema, SystemInfoSchema } from '../schemas.ts';

export function registerSystemRoutes(app: App): void {
  app.get(
    '/system/info',
    {
      config: { access: 'system.view' },
      schema: {
        tags: ['system'],
        summary: 'Get the version and platform of the server',
        response: { 200: SystemInfoSchema, '4xx': ErrorSchema },
      },
    },
    () => ({
      version: VERSION,
      uptime: Math.floor(process.uptime()),
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
    }),
  );
}
