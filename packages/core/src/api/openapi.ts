import swagger from '@fastify/swagger';
import type { FastifyInstance } from 'fastify';
import { SESSION_PERMISSIONS, type Permission } from '../access/permissions.ts';
import { VERSION } from '../version.ts';

/** Describes the routes registered after it. The document is only built when first requested. */
export async function installOpenApi(app: FastifyInstance): Promise<void> {
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Nexum+ API',
        version: VERSION,
        description:
          'Live values are not part of this document: they are delivered over the WebSocket at `/api/v1/ws`.',
      },
      components: {
        securitySchemes: {
          accessToken: { type: 'http', scheme: 'bearer', description: 'An API token' },
          mcpToken: { type: 'http', scheme: 'bearer', description: 'An MCP token' },
          session: { type: 'apiKey', in: 'cookie', name: 'nexum_session' },
        },
      },
      security: [{ accessToken: [] }, { session: [] }],
    },
    transform: ({ schema, url, route }) => {
      const access = route.config?.access;
      return {
        url,
        schema: {
          ...schema,
          'x-access': access,
          ...((route.config?.session || SESSION_PERMISSIONS.has(access as Permission)) && { 'x-session-only': true, security: [{ session: [] }] }),
          ...(route.config?.token && { 'x-token-only': route.config.token, security: [{ [route.config.token === 'mcp' ? 'mcpToken' : 'accessToken']: [] }] }),
          ...(access === 'public' && { security: [] }),
        },
      };
    },
  });
}
