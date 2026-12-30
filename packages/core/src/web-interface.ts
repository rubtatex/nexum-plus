import { existsSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import staticFiles from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import { ApiError } from './api/errors.ts';

const HASHED_ASSETS = 'assets/';

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  // Vuetify writes its theme as an inline style sheet.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * Serves the built interface, choosing the precompressed variant the browser accepts. The files are
 * listed once at start: a request can only ever reach a listed file.
 */
export async function installWebInterface(app: FastifyInstance, root: string): Promise<boolean> {
  if (!existsSync(join(root, 'index.html'))) return false;

  const files = new Set(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll(sep, '/')),
  );

  await app.register(staticFiles, { root, serve: false, preCompressed: true, cacheControl: false });

  app.get('/*', { config: { access: 'public' }, schema: { hide: true } }, (request, reply) => {
    const path = (request.params as { '*': string })['*'];
    reply.header('vary', 'accept-encoding').header('content-security-policy', CONTENT_SECURITY_POLICY);

    if (path !== 'index.html' && files.has(path)) {
      const isHashed = path.startsWith(HASHED_ASSETS);
      reply.header('cache-control', isHashed ? 'public, max-age=31536000, immutable' : 'no-cache');
      return reply.sendFile(path);
    }

    // A page opened before an update of the server asks for files that went with the former version.
    if (path.startsWith(HASHED_ASSETS)) {
      reply.header('cache-control', 'no-store');
      throw new ApiError(404, 'page_file_gone', 'This file belongs to another version of the interface: load the page again');
    }

    // Anything else is a page of the interface, except the API and missing files.
    const isApi = path === 'api' || path.startsWith('api/');
    const looksLikeFile = path !== 'index.html' && path.slice(path.lastIndexOf('/') + 1).includes('.');
    if (isApi || looksLikeFile) throw new ApiError(404, 'not_found', 'Not found');
    return reply.header('cache-control', 'no-store').sendFile('index.html');
  });
  return true;
}
