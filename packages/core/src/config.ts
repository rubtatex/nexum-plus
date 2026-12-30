import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { HOST_NAME } from './access/hosts.ts';
import { GITHUB, toLocalGitHub, type GitHubAddresses } from './store/github.ts';
import { parseCoordinates, type Repository } from './store/repository.ts';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

export interface Config {
  host: string;
  port: number;
  dataPath: string;
  logLevel: string;
  allowedHosts: string[];
  /** Announces a device that does not exist, to try discovery. */
  demo: boolean;
  /** Where the list of community integrations is: `owner/name/branch/file.json`. */
  storeIndex: string;
  github: GitHubAddresses;
  /** Where later versions of the server are published. */
  updateRepository: Repository;
  /** Set by the start script of an installation: where the versions are, and which kind of installation it is. */
  versionsPath: string | null;
  layout: number;
  /** Set while developing: the address that stands for all of GitHub. */
  fakeGitHub: string | null;
}

const RAW_FILES = 'https://raw.githubusercontent.com/';
const DEFAULT_INDEX = 'rubtatex/nexum-plus-store';
const DEFAULT_REPOSITORY = 'rubtatex/nexum-plus';

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const port = Number(env.NEXUM_PORT || 8642);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`NEXUM_PORT must be a port number, got "${env.NEXUM_PORT}"`);
  }

  const logLevel = env.NEXUM_LOG_LEVEL || 'info';
  if (!(LOG_LEVELS as readonly string[]).includes(logLevel)) {
    throw new Error(`NEXUM_LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')}, got "${logLevel}"`);
  }

  const allowedHosts = (env.NEXUM_ALLOWED_HOSTS ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((name) => name.toLowerCase());
  const badName = allowedHosts.find((name) => !HOST_NAME.test(name));
  if (badName !== undefined) {
    throw new Error(`NEXUM_ALLOWED_HOSTS must list host names without port, got "${badName}"`);
  }

  const fakeGitHub = env.NEXUM_DEV_GITHUB ? readLocalOrigin(env.NEXUM_DEV_GITHUB) : null;

  const updateRepository = parseCoordinates(env.NEXUM_UPDATE_REPOSITORY || DEFAULT_REPOSITORY);
  if (!updateRepository) throw new Error(`NEXUM_UPDATE_REPOSITORY must be owner/name, got "${env.NEXUM_UPDATE_REPOSITORY}"`);

  return {
    host: env.NEXUM_HOST || '0.0.0.0',
    port,
    dataPath: resolve(env.NEXUM_DATA_PATH || join(homedir(), '.nexumplus')),
    logLevel,
    allowedHosts,
    demo: env.NEXUM_DEMO === '1',
    storeIndex: readStoreIndex(env.NEXUM_STORE_INDEX || DEFAULT_INDEX),
    github: fakeGitHub === null ? GITHUB : toLocalGitHub(fakeGitHub),
    fakeGitHub,
    updateRepository,
    versionsPath: env.NEXUM_VERSIONS_PATH ? resolve(env.NEXUM_VERSIONS_PATH) : null,
    layout: Number(env.NEXUM_LAYOUT || 1),
  };
}

/** `owner/name`, for `index.json` on its default branch, or the raw address of a file on GitHub. */
function readStoreIndex(text: string): string {
  if (parseCoordinates(text)) return `${text}/HEAD/index.json`;
  const [owner, name, ...rest] = text.startsWith(RAW_FILES) ? text.slice(RAW_FILES.length).split('/') : [];
  const isFile = rest.length >= 2 && rest.every((part) => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(part));
  if (isFile && parseCoordinates(`${owner}/${name}`)) return [owner, name, ...rest].join('/');
  throw new Error(`NEXUM_STORE_INDEX must be owner/name or ${RAW_FILES}owner/name/branch/file.json, got "${text}"`);
}

/** Only this machine: a server in use must not be led to take its integrations from anywhere else. */
function readLocalOrigin(text: string): string {
  const url = URL.parse(text);
  const isLocal = url?.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (!isLocal || text.replace(/\/$/, '') !== url.origin) {
    throw new Error(`NEXUM_DEV_GITHUB must be an address of this machine such as http://127.0.0.1:8700, got "${text}"`);
  }
  return url.origin;
}
