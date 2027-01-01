import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

/**
 * Stands for GitHub, from a folder read at each request:
 *
 * ```
 * index.json                                      the list of community integrations
 * control.json                                    { "offline": true } or { "rateLimited": true }
 * repos/<owner>/<name>/latest                     the tag of the latest release; none without this file
 * repos/<owner>/<name>/moved                      the repository redirects elsewhere
 * repos/<owner>/<name>/releases/<tag>/<files>     what is attached to a release
 * repos/<owner>/<name>/releases/<tag>/release.json  what the API says otherwise: `body`, `published_at`, and for
 *                                                 the tests `digest`, `redirect`, `tag_name`
 * repos/<owner>/<name>/files/<branch>/<path>      a file of the repository, such as a blueprint
 * gists/<id>/<files>                              the files of a gist
 * ```
 */
export interface FakeGitHub {
  origin: string;
  requests: { path: string; headers: IncomingMessage['headers'] }[];
  /** Answers instead of the folder when it returns true. */
  intercept: ((path: string, response: ServerResponse) => boolean) | undefined;
  close: () => Promise<void>;
}

/** Any repository has the same index, whichever name the server is given for it. */
const RAW = /^\/raw\/[^/]+\/[^/]+\/[^/]+\/index\.json$/;
const REPOSITORY = /^\/api\/repos\/([^/]+)\/([^/]+)(\/releases\/(?:latest|tags\/[^/]+))?$/;
const RAW_FILE = /^\/raw\/([^/]+)\/([^/]+)\/(.+)$/;
const GIST = /^\/api\/gists\/([0-9a-f]+)$/;
const LATEST_FILE = /^\/web\/([^/]+)\/([^/]+)\/releases\/latest\/download\/([^/]+)$/;
const DOWNLOAD = /^\/web\/([^/]+)\/([^/]+)\/releases\/download\/([^/]+)\/([^/]+)$/;
const ASSET = /^\/assets\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)$/;

/** GitHub takes the name of an owner and of a repository in any case. Not every file system does. */
const inAnyCase = (path: string): string =>
  path.replace(/^\/(api\/repos|web|assets|raw)\/([^/]+)\/([^/]+)/, (_, kind: string, owner: string, name: string) => `/${kind}/${owner.toLowerCase()}/${name.toLowerCase()}`);

export async function startFakeGitHub(folder: string, port = 0): Promise<FakeGitHub> {
  const readJson = (...parts: string[]): Record<string, unknown> => {
    const file = join(folder, ...parts);
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {};
  };
  const readText = (...parts: string[]): string | undefined => {
    const file = join(folder, ...parts);
    return existsSync(file) ? readFileSync(file, 'utf8').trim() : undefined;
  };

  const answer = (path: string, request: IncomingMessage, response: ServerResponse): void => {
    const control = readJson('control.json');
    if (control.offline === true) {
      request.socket.destroy();
      return;
    }
    const isApi = path.startsWith('/api/');
    if (isApi) {
      const isSpent = control.rateLimited === true;
      response.setHeader('x-ratelimit-limit', '60');
      response.setHeader('x-ratelimit-remaining', isSpent ? '0' : '42');
      response.setHeader('x-ratelimit-reset', String(Math.ceil(Date.now() / 1000) + 90));
      if (isSpent) {
        send(request, response, 403, JSON.stringify({ message: 'API rate limit exceeded' }));
        return;
      }
    }

    if (RAW.test(path)) {
      const index = readText('index.json');
      if (index === undefined) send(request, response, 404, '404: Not Found');
      else send(request, response, 200, index);
      return;
    }
    const [, rawOwner = '', rawName = '', rawFile = ''] = RAW_FILE.exec(path) ?? [];
    if (rawOwner) {
      const file = join(folder, 'repos', rawOwner, rawName, 'files', ...rawFile.split('/').map(decodeURIComponent));
      if (existsSync(file) && statSync(file).isFile()) send(request, response, 200, readFileSync(file));
      else send(request, response, 404, '404: Not Found');
      return;
    }
    const [, gist = ''] = GIST.exec(path) ?? [];
    if (gist) {
      const place = join(folder, 'gists', gist);
      if (!existsSync(place)) {
        send(request, response, 404, JSON.stringify({ message: 'Not Found' }));
        return;
      }
      const files = readdirSync(place).map((filename) => [filename, { filename, truncated: false, content: readFileSync(join(place, filename), 'utf8') }]);
      send(request, response, 200, JSON.stringify({ id: gist, files: Object.fromEntries(files) }));
      return;
    }
    const [, owner = '', name = '', wanted] = REPOSITORY.exec(path) ?? [];
    if (owner) {
      const repository = ['repos', owner, name];
      const moved = readText(...repository, 'moved');
      const named = wanted && /tags\/(.+)$/.exec(wanted)?.[1];
      const tag = named ? decodeURIComponent(named) : readText(...repository, 'latest');
      const isMissing = !tag || !existsSync(join(folder, ...repository, 'releases', tag));
      if (moved) {
        response.writeHead(301, { location: `${origin}/api/repos/${moved}${wanted ?? ''}` }).end('{}');
      } else if (!existsSync(join(folder, ...repository)) || (wanted && isMissing)) {
        send(request, response, 404, JSON.stringify({ message: 'Not Found' }));
      } else if (!wanted) {
        send(request, response, 200, JSON.stringify({ full_name: `${owner}/${name}`, private: false }));
      } else {
        const release = join(...repository, 'releases', tag!);
        const said = readJson(release, 'release.json');
        const assets = readdirSync(join(folder, release)).filter((file) => file !== 'release.json').map((file) => {
          const content = readFileSync(join(folder, release, file));
          const sum = createHash('sha256').update(content).digest('hex');
          return {
            name: file,
            size: content.length,
            state: 'uploaded',
            digest: said.digest ?? `sha256:${sum}`,
            browser_download_url: 'https://example.invalid/never-used',
          };
        });
        const body = { tag_name: tag, draft: false, prerelease: false, published_at: '2026-12-01T10:00:00Z', body: `Release ${tag}`, assets, ...said };
        send(request, response, 200, JSON.stringify(body));
      }
      return;
    }
    const [, holder = '', project = '', wantedFile = ''] = LATEST_FILE.exec(path) ?? [];
    if (holder) {
      const tag = readText('repos', holder, project, 'latest');
      if (tag) response.writeHead(302, { location: `${origin}/web/${holder}/${project}/releases/download/${tag}/${wantedFile}` }).end();
      else send(request, response, 404, 'Not Found');
      return;
    }
    const download = DOWNLOAD.exec(path)?.slice(1).map(decodeURIComponent);
    if (download) {
      const [owner = '', name = '', tag = '', file = ''] = download;
      const { redirect } = readJson('repos', owner, name, 'releases', tag, 'release.json');
      const location = typeof redirect === 'string' ? redirect : `${origin}/assets/${download.map(encodeURIComponent).join('/')}?key=temporary`;
      const isThere = existsSync(join(folder, 'repos', owner, name, 'releases', tag, file));
      if (isThere) response.writeHead(302, { location }).end();
      else send(request, response, 404, 'Not Found');
      return;
    }
    const asset = ASSET.exec(path)?.slice(1).map(decodeURIComponent);
    const file = asset && join(folder, 'repos', asset[0]!, asset[1]!, 'releases', asset[2]!, asset[3]!);
    if (file && existsSync(file)) send(request, response, 200, readFileSync(file));
    else send(request, response, 404, 'Not Found');
  };

  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url!, 'http://localhost');
    fake.requests.push({ path: pathname, headers: request.headers });
    if (!fake.intercept?.(pathname, response)) answer(inAnyCase(pathname), request, response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const fake: FakeGitHub = {
    origin,
    requests: [],
    intercept: undefined,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
  return fake;
}

/** With an ETag, and 304 when it is the one the client has. */
function send(request: IncomingMessage, response: ServerResponse, status: number, body: string | Buffer): void {
  const etag = `W/"${createHash('sha256').update(body).digest('hex').slice(0, 20)}"`;
  if (status === 200 && request.headers['if-none-match'] === etag) response.writeHead(304, { etag }).end();
  else response.writeHead(status, { 'content-length': Buffer.byteLength(body), ...(status === 200 && { etag }) }).end(body);
}
