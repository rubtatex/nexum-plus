import type { ErrorDetails } from '../api/errors.ts';
import { VERSION } from '../version.ts';

/**
 * The part of the Model Context Protocol that a server with nothing but tools needs, over Streamable HTTP and
 * without sessions: https://modelcontextprotocol.io/specification. It knows nothing of rights nor of devices.
 *
 * Since `2026-07-28` each request says its revision in `_meta`, and there is no handshake. Before, a client starts
 * with `initialize`, then names in a header the revision that was agreed. Both kinds are served, each request alone.
 */
const STATELESS = '2026-07-28';
/** Those with a handshake, from the latest. The one before them had another transport. */
const HANDSHAKE = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;
/** The only one with batches, and without structured results. Meant when nothing is said: it had no header. */
const OLDEST = '2025-03-26';
const SUPPORTED = [STATELESS, ...HANDSHAKE] as const;
type Revision = (typeof SUPPORTED)[number];

/** Each answer to `tools/list` weighs some 30 KB. */
const MAX_BATCH = 50;

const META = {
  version: 'io.modelcontextprotocol/protocolVersion',
  capabilities: 'io.modelcontextprotocol/clientCapabilities',
  server: 'io.modelcontextprotocol/serverInfo',
} as const;

const CODES = {
  parse: -32700,
  invalidRequest: -32600,
  unknownMethod: -32601,
  invalidParams: -32602,
  internal: -32603,
  headerMismatch: -32020,
  unsupportedVersion: -32022,
} as const;

const SERVER = { name: 'nexum-plus', title: 'Nexum+', version: VERSION };
const CAPABILITIES = { tools: {} };

/** For the model: what no single tool says. */
const INSTRUCTIONS =
  'Nexum+ drives physical devices worn or used by a person, electrostimulation among them. Every command acts on someone at once. ' +
  'Read what a device can do before driving it. Raise intensities slowly, and only as the person asks. Before a capability ' +
  'whose sensitivity is "critical" leaves its safe value, or before starting an automation whose `confirm` is not empty, ask the ' +
  'person. The server applies the rights and the ceilings of this access token: a value above a ceiling is lowered, ' +
  'and the answer says so. When anything seems wrong, or the person wants out, call stop_everything first and talk afterwards. ' +
  'Only a person can release the general stop, in the interface of Nexum+.';

/** As the protocol describes a tool. */
export interface ToolDescription {
  name: string;
  title: string;
  description: string;
  inputSchema: object;
  outputSchema: object;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
}

/** `summary` is one or two sentences; `data` follows the schema of the tool. An error is what the API would answer. */
export type ToolResult = { summary: string; data: object } | { error: { code: string; message: string } & ErrorDetails };

/** The tools of whoever sent the request. */
export interface ToolBox {
  list: () => ToolDescription[];
  /** Undefined when there is no such tool. */
  call: (name: string, input: unknown) => Promise<ToolResult> | undefined;
}

export interface McpRequest {
  body: unknown;
  header: (name: string) => string | undefined;
  tools: ToolBox;
  /** Told of what is not the fault of the client. */
  onError: (error: unknown) => void;
}

/** Without a body when nothing was asked. */
export interface McpAnswer {
  status: number;
  body?: object;
}

type Id = string | number;
type Fields = Record<string, unknown>;

/** `id` is absent from what expects no answer: a notification, or an answer to something never asked. */
interface Message {
  id?: Id;
  method: string;
  params: Fields;
}

class RpcError extends Error {
  readonly code: number;
  /** Of the HTTP answer. */
  readonly status: number;
  readonly data: object | undefined;

  constructor(code: number, message: string, { status = 400, data }: { status?: number; data?: object } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.data = data;
  }
}

export async function answerMcp(request: McpRequest): Promise<McpAnswer> {
  const { body } = request;
  if (!Array.isArray(body)) return answerOne(request, body);

  const revision = request.header('mcp-protocol-version') ?? OLDEST;
  if (revision !== OLDEST) return refuse(new RpcError(CODES.invalidRequest, `Revision ${revision} has no batches`));
  if (body.length === 0 || body.length > MAX_BATCH) return refuse(new RpcError(CODES.invalidRequest, `A batch holds 1 to ${MAX_BATCH} messages`));
  // All at once, begun in their order: a stop does not wait for the command before it.
  const answers = await Promise.all(body.map((message: unknown) => answerOne(request, message, true)));
  const bodies = answers.flatMap((answer) => answer.body ?? []);
  return bodies.length > 0 ? { status: 200, body: bodies } : { status: 202 };
}

/** What was sent is not JSON. */
export const answerUnreadable = (message: string): McpAnswer => refuse(new RpcError(CODES.parse, message));

async function answerOne(request: McpRequest, sent: unknown, isBatched = false): Promise<McpAnswer> {
  const id = readId(sent);
  try {
    const message = readMessage(sent);
    const revision = isBatched ? OLDEST : findRevision(message, request.header);
    if (message.id === undefined) return { status: 202 };
    if (isBatched && message.method === 'initialize') throw new RpcError(CODES.invalidRequest, 'initialize cannot be part of a batch');
    const result = await run(message, revision, request.tools);
    return { status: 200, body: { jsonrpc: '2.0', id: message.id, result } };
  } catch (error) {
    if (error instanceof RpcError) return refuse(error, id);
    request.onError(error);
    return refuse(new RpcError(CODES.internal, 'Internal error', { status: 200 }), id);
  }
}

function refuse({ code, message, status, data }: RpcError, id?: Id): McpAnswer {
  return { status, body: { jsonrpc: '2.0', ...(id !== undefined && { id }), error: { code, message, ...(data && { data }) } } };
}

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

function readId(sent: unknown): Id | undefined {
  const id = isFields(sent) ? sent.id : undefined;
  return typeof id === 'string' || Number.isSafeInteger(id) ? (id as Id) : undefined;
}

function readMessage(sent: unknown): Message {
  if (!isFields(sent) || sent.jsonrpc !== '2.0') throw new RpcError(CODES.invalidRequest, 'Not a JSON-RPC 2.0 message');
  const { method, params = {} } = sent;
  if (method === undefined && ('result' in sent || 'error' in sent)) return { method: '', params: {} };
  if (typeof method !== 'string') throw new RpcError(CODES.invalidRequest, 'method must be a text');
  if (!isFields(params)) throw new RpcError(CODES.invalidParams, 'params must be an object');
  if (!('id' in sent)) return { method, params };
  const id = readId(sent);
  if (id === undefined) throw new RpcError(CODES.invalidRequest, 'id must be a text or an integer');
  return { id, method, params };
}

/** The revision a request is written in, once checked that it says so as that revision wants. */
function findRevision({ id, method, params }: Message, header: McpRequest['header']): Revision {
  const inHeader = header('mcp-protocol-version');
  const meta = isFields(params._meta) ? params._meta : {};
  const inBody = meta[META.version];
  // The handshake says its own in its parameters.
  if (inBody === undefined && method === 'initialize') return OLDEST;
  if (inBody !== undefined && inBody !== inHeader) {
    throw new RpcError(CODES.headerMismatch, `Header mismatch: MCP-Protocol-Version is not the ${META.version} of the body`);
  }
  const requested = inHeader ?? OLDEST;
  const revision = SUPPORTED.find((supported) => supported === requested);
  if (!revision) throw new RpcError(CODES.unsupportedVersion, 'Unsupported protocol version', { data: { supported: SUPPORTED, requested } });
  // What a notification must carry is not said, and nothing is done of it.
  if (revision !== STATELESS || id === undefined) return revision;

  if (inBody === undefined) throw new RpcError(CODES.invalidParams, `_meta must hold ${META.version}`);
  if (header('mcp-method') !== method) throw new RpcError(CODES.headerMismatch, 'Header mismatch: Mcp-Method is not the method of the body');
  if (method === 'tools/call' && decodeHeader(header('mcp-name')) !== params.name) {
    throw new RpcError(CODES.headerMismatch, 'Header mismatch: Mcp-Name is not the name of the body');
  }
  if (!isFields(meta[META.capabilities])) throw new RpcError(CODES.invalidParams, `_meta must hold ${META.capabilities}`);
  return revision;
}

/** What a header cannot hold as it is comes in Base64. */
function decodeHeader(value: string | undefined): string | undefined {
  const encoded = /^=\?base64\?(.*)\?=$/.exec(value ?? '')?.[1];
  return encoded === undefined ? value : Buffer.from(encoded, 'base64').toString('utf8');
}

async function run({ method, params }: Message, revision: Revision, tools: ToolBox): Promise<object> {
  const isStateless = revision === STATELESS;
  const complete = (result: object) => (isStateless ? { resultType: 'complete', ...result, _meta: { [META.server]: SERVER } } : result);
  // Rights may change at any moment, and the list with them.
  const uncached = isStateless ? { ttlMs: 0, cacheScope: 'private' } : {};

  switch (method) {
    case 'tools/list':
      if (params.cursor !== undefined) throw new RpcError(CODES.invalidParams, 'There is one page only');
      return complete({ tools: revision === OLDEST ? tools.list().map(withoutOutput) : tools.list(), ...uncached });
    case 'tools/call':
      return complete(await call(params, tools, revision));
    case 'server/discover':
      if (!isStateless) break;
      return complete({ supportedVersions: SUPPORTED, capabilities: CAPABILITIES, instructions: INSTRUCTIONS, ...uncached });
    case 'initialize': {
      if (isStateless) break;
      const { protocolVersion: wanted } = params;
      if (typeof wanted !== 'string') throw new RpcError(CODES.invalidParams, 'protocolVersion must be a text');
      const agreed = HANDSHAKE.find((supported) => supported === wanted) ?? HANDSHAKE[0];
      return { protocolVersion: agreed, capabilities: CAPABILITIES, serverInfo: SERVER, instructions: INSTRUCTIONS };
    }
    case 'ping':
      if (isStateless) break;
      return {};
  }
  throw new RpcError(CODES.unknownMethod, `Method not found: ${method}`, { status: isStateless ? 404 : 200 });
}

function withoutOutput({ name, title, description, inputSchema, annotations }: ToolDescription): object {
  return { name, description, inputSchema, annotations: { title, ...annotations } };
}

async function call({ name, arguments: input = {} }: Fields, tools: ToolBox, revision: Revision): Promise<object> {
  const answer = typeof name === 'string' ? tools.call(name, input) : undefined;
  if (!answer) throw new RpcError(CODES.invalidParams, `Unknown tool: ${String(name)}`, { status: 200 });
  const result = await answer;
  // Not as structured content, which has to follow the schema of the tool even then for some clients.
  if ('error' in result) return { content: [toText(JSON.stringify({ error: result.error }))], isError: true };
  const { summary, data } = result;
  // Many clients only show the texts to the model.
  const content = [toText(summary), toText(JSON.stringify(data))];
  return { content, ...(revision !== OLDEST && { structuredContent: data }), isError: false };
}

const toText = (text: string) => ({ type: 'text', text });
