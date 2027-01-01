import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import { requireAuth } from '../../access/guard.ts';
import { answerMcp, answerUnreadable, type McpAnswer } from '../../mcp/protocol.ts';
import { createTools } from '../../mcp/tools.ts';
import type { ApiContext, App } from '../context.ts';
import { ApiError } from '../errors.ts';
import { McpSettingsSchema, UpdateMcpSettingsBody } from '../mcp-schemas.ts';
import { ErrorSchema } from '../schemas.ts';

/** The server as an assistant sees it. What it may do is what its access token gives, checked where it is for anyone. */
export function registerMcpRoutes(app: App, context: ApiContext): void {
  const { settings } = context;
  const toolsOf = createTools(context);
  const tags = ['mcp'];
  const manage = { access: 'system.manage' } as const;

  const route = {
    // Each tool asks for its own permission.
    config: { access: 'signed-in', token: 'mcp' },
    onRequest: async () => {
      if (!settings.readMcp().enabled) throw new ApiError(403, 'mcp_disabled', 'The MCP server is turned off');
    },
    onSend: async (_request: FastifyRequest, reply: FastifyReply) => {
      if (reply.statusCode === 401) reply.header('www-authenticate', 'Bearer');
    },
  } as const;

  app.post(
    '/mcp',
    {
      ...route,
      errorHandler: (error: FastifyError, _request, reply) => {
        if (error instanceof ApiError || error.statusCode !== 400) throw error;
        send(reply, answerUnreadable(error.message));
      },
      schema: {
        tags,
        summary: 'Talk to the MCP server',
        description:
          'Model Context Protocol over Streamable HTTP, without sessions nor streams: one JSON-RPC message in, one JSON answer out. ' +
          'Revisions `2026-07-28`, `2025-11-25`, `2025-06-18` and `2025-03-26`. Only with an MCP token, whose permissions decide ' +
          'which tools there are: an API token is refused (`api_token_not_for_mcp`). `mcp_disabled` (403) while it is turned off. A mistake in the protocol is a JSON-RPC error; what a ' +
          'tool is refused is a result with `isError`, which holds the error of the API.',
        body: Type.Unknown({ description: 'A JSON-RPC 2.0 message' }),
        response: {
          200: Type.Unknown({ description: 'The JSON-RPC answer' }),
          202: Type.Null({ description: 'A notification was received' }),
          '4xx': Type.Unknown({ description: 'A JSON-RPC error, or an error of the API when the request did not reach the MCP server' }),
        },
      },
    },
    async (request, reply) => {
      const answer = await answerMcp({
        body: request.body,
        header: (name) => {
          const value = request.headers[name];
          return Array.isArray(value) ? value.join(', ') : value;
        },
        tools: toolsOf(requireAuth(request)),
        onError: (error) => request.log.error({ err: error }, 'MCP request failed'),
      });
      return send(reply, answer);
    },
  );

  // There is no stream to open and no session to end.
  app.route({
    ...route,
    method: ['GET', 'DELETE'],
    url: '/mcp',
    schema: { hide: true },
    handler: (_request, reply) => {
      reply.header('allow', 'POST');
      throw new ApiError(405, 'method_not_allowed', 'Only POST is answered');
    },
  });

  app.get(
    '/mcp/settings',
    {
      config: manage,
      schema: { tags, summary: 'Tell whether the MCP server is on', response: { 200: McpSettingsSchema, '4xx': ErrorSchema } },
    },
    () => settings.readMcp(),
  );

  app.patch(
    '/mcp/settings',
    {
      config: manage,
      schema: {
        tags,
        summary: 'Turn the MCP server on or off',
        description: 'Applies at once. Access tokens stay as they are.',
        body: UpdateMcpSettingsBody,
        response: { 200: McpSettingsSchema, '4xx': ErrorSchema },
      },
    },
    (request) => settings.updateMcp(request.body),
  );
}

const send = (reply: Pick<FastifyReply, 'code'>, { status, body }: McpAnswer) => reply.code(status).send(body);
