import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import websocket from '@fastify/websocket';
import { fastify, LogController, type FastifyBaseLogger, type FastifyError } from 'fastify';
import { Accounts, type Auth } from './access/accounts.ts';
import { authenticateCookie, checkOrigin, installAccessControl, type RouteAccess } from './access/guard.ts';
import { createKnownHosts } from './access/hosts.ts';
import { Audio } from './audio/audio.ts';
import type { AudioSystem } from './audio/system.ts';
import { Automations } from './automations/automations.ts';
import { Blueprints } from './blueprints/blueprints.ts';
import { BlueprintLibrary } from './blueprints/library.ts';
import { Dashboards } from './dashboards/dashboards.ts';
import { Commands } from './devices/commands.ts';
import type { DeviceTimeouts } from './devices/device.ts';
import { DeviceRegistry } from './devices/registry.ts';
import { Discovery } from './discovery/discovery.ts';
import { createBluetoothScanner } from './discovery/bluetooth-scanner.ts';
import { createMdnsScanner } from './discovery/mdns-scanner.ts';
import type { Scanner } from './discovery/scanner.ts';
import { createSerialScanner } from './discovery/serial-scanner.ts';
import { History, type HistoryOptions } from './history/history.ts';
import { IntegrationCards } from './integrations/cards.ts';
import { Flows } from './integrations/flows.ts';
import { IntegrationManager } from './integrations/manager.ts';
import { listMdnsTypes, readManifests } from './integrations/manifests.ts';
import { IntegrationTranslations } from './integrations/translations.ts';
import { GeneralStop } from './safety/general-stop.ts';
import { NetworkName, type NetworkNameSystem } from './system/network-name.ts';
import { Settings } from './system/settings.ts';
import type { ApiContext, App } from './api/context.ts';
import { ApiError } from './api/errors.ts';
import { API_PREFIX } from './api/prefix.ts';
import { installOpenApi } from './api/openapi.ts';
import { registerAutomationRoutes } from './api/routes/automations.ts';
import { registerBlueprintRoutes } from './api/routes/blueprints.ts';
import { registerAudioRoutes } from './api/routes/audio.ts';
import { registerAuthRoutes } from './api/routes/auth.ts';
import { registerCardRoutes } from './api/routes/cards.ts';
import { registerDashboardRoutes } from './api/routes/dashboards.ts';
import { registerDeviceRoutes } from './api/routes/devices.ts';
import { registerDiscoveryRoutes } from './api/routes/discovery.ts';
import { registerHistoryRoutes } from './api/routes/history.ts';
import { registerIntegrationRoutes } from './api/routes/integrations.ts';
import { registerMcpRoutes } from './api/routes/mcp.ts';
import { registerOnboardingRoutes } from './api/routes/onboarding.ts';
import { registerSafetyRoutes } from './api/routes/safety.ts';
import { registerSettingsRoutes } from './api/routes/settings.ts';
import { registerStoreRoutes } from './api/routes/store.ts';
import { registerSystemRoutes } from './api/routes/system.ts';
import { registerTranslationRoutes } from './api/routes/translations.ts';
import { registerUpdateRoutes } from './api/routes/update.ts';
import { registerUserRoutes } from './api/routes/users.ts';
import { RealtimeGateway, type GatewayOptions } from './realtime/gateway.ts';
import { StateStore } from './state/state-store.ts';
import type { Storage } from './storage/storage.ts';
import { GitHub, type GitHubAddresses, type GitHubOptions } from './store/github.ts';
import { PROJECT_REPOSITORY, type Repository } from './store/repository.ts';
import { Store, type StoreOptions } from './store/store.ts';
import { VersionsFolder } from './store/versions-folder.ts';
import type { Installation } from './update/installation.ts';
import { Driving } from './update/driving.ts';
import { ServerUpdate, type UpdateOptions } from './update/update.ts';
import { VERSION } from './version.ts';
import { defineHealthTopic } from './system/health-topic.ts';
import type { Hardware } from './transports/hardware.ts';
import { TransportHub } from './transports/transport-hub.ts';
import { installWebInterface } from './web-interface.ts';

/** `src/` and `dist/` sit at the same depth, so this holds in development and once built. */
const INTERFACE_PATH = fileURLToPath(new URL('../../app/dist', import.meta.url));
const INTEGRATIONS_PATH = fileURLToPath(new URL('../../../integrations', import.meta.url));

const MAX_REQUEST_BYTES = 256 * 1024;
/** To finish a change to an integration, or what an update was downloading, once everything is safe. */
const STORE_CLOSE_TIMEOUT_MS = 1_000;

export interface ServerOptions {
  storage: Storage;
  log: FastifyBaseLogger;
  interfacePath?: string;
  /** Names the server answers to, besides IP addresses and the machine's own names. */
  allowedHosts?: readonly string[];
  hashPassword?: (password: string) => Promise<string>;
  realtime?: Pick<GatewayOptions, 'authTimeoutMs' | 'heartbeatMs'>;
  /** Holds one folder per integration. */
  integrationsPath?: string;
  store: {
    /** Holds the code of community integrations. Made when the first one comes. */
    path: string;
    /** Where they come from. None by default: nothing outside is then ever asked. */
    github?: GitHubAddresses;
    /** `owner/name/branch/file.json` of their list. */
    index?: string;
  } & Pick<StoreOptions, 'timers' | 'previewLifetimeMs'> &
    Pick<GitHubOptions, 'fetch' | 'idleTimeoutMs'>;
  /** How the server changes its own version. Without it, it only tells whether there is a later one. */
  update?: {
    /** `owner/name` of the server. */
    repository?: Repository;
    installation?: Installation | undefined;
    /** Folder of the data, saved before a change. */
    dataPath: string;
    /** Ends the process. The caller then closes the app, awaits `update.commit()` and closes the storage. */
    restart: () => void;
  } & Partial<Pick<UpdateOptions, 'version' | 'architecture' | 'timers' | 'previewLifetimeMs' | 'restartDelayMs' | 'readFreeBytes' | 'probe'>>;
  /** Where the log and the curves are kept. Nothing is recorded by default. */
  history?: HistoryOptions;
  /** What devices are reached with. None by default. Each part comes with its own scanner. */
  hardware?: Hardware;
  /** How the machine makes sound. By default it has no output. */
  audio?: { system?: AudioSystem };
  /** Gives the server a name on the local network. Without it, nothing is ever announced. */
  networkName?: NetworkNameSystem;
  /** What else looks for devices. */
  scanners?: readonly Scanner[];
  timeouts?: DeviceTimeouts & { setupMs?: number; flowStepMs?: number; flowLifetimeMs?: number };
}

export interface Server extends ApiContext {
  app: App;
  /** What each route requires, keyed by `METHOD /address`. */
  routeAccess: ReadonlyMap<string, RouteAccess>;
}

/** Assembles the server without listening. The caller keeps ownership of `storage`. */
export async function createServer(options: ServerOptions): Promise<Server> {
  const { storage, log } = options;
  const accounts = new Accounts({
    storage,
    ...(options.hashPassword && { hash: options.hashPassword }),
  });
  const state = new StateStore({
    onError: (error, topic) => log.error({ err: error, topic }, 'live topic failed'),
  });
  defineHealthTopic(state);
  const settings = new Settings(storage.settings);
  const networkName = new NetworkName({ settings, log, system: options.networkName });
  const { timeouts } = options;
  const installed = readManifests(options.integrationsPath ?? INTEGRATIONS_PATH, log);
  const shipped = new Set(installed.keys());
  const versions = new VersionsFolder(options.store.path, log);
  const community = versions.readAll(storage.community.list(), shipped);
  for (const [id, integration] of community.installed) installed.set(id, integration);
  const cards = new IntegrationCards(installed);
  const devices = new DeviceRegistry({ storage, state, log, cards, timeouts });
  const generalStop = new GeneralStop({ devices, settings: storage.settings, state, log });
  const commands = new Commands({
    accounts,
    devices,
    requireRunning: (command) => generalStop.requireRunning(command),
    onSettled: (device) => generalStop.refreshKept(device),
    log,
  });
  const audio = new Audio({
    storage,
    devices,
    state,
    log,
    system: options.audio?.system,
    requireRunning: () => generalStop.requireRunning(),
    getAddress: () => app.server.address() as AddressInfo | null,
  });
  generalStop.onChange(({ action }) => {
    if (action === 'stopped') void audio.stopAll();
  });
  accounts.onAccessChange(() => audio.refreshTargets());
  const { hardware = {} } = options;
  const transports = new TransportHub(hardware);
  const integrations = new IntegrationManager({
    installed,
    storage,
    devices,
    transports,
    audio,
    log,
    setupTimeoutMs: timeouts?.setupMs,
  });
  const discovery = new Discovery({
    scanners: [
      ...(hardware.serial ? [createSerialScanner(transports.serial)] : []),
      ...(hardware.bluetooth ? [createBluetoothScanner(transports.bluetooth)] : []),
      ...(hardware.mdns
        ? [createMdnsScanner(hardware.mdns, () => listMdnsTypes([...installed.values()].map(({ manifest }) => manifest)))]
        : []),
      ...(options.scanners ?? []),
    ],
    integrations,
    ignored: storage.ignoredDiscoveries,
    state,
    log,
  });
  integrations.onChange(() => discovery.refresh());
  integrations.onChange(() => audio.refreshTargets());
  const library = new BlueprintLibrary(storage);
  const automations = new Automations({ storage, blueprints: library.find, accounts, devices, commands, generalStop, state, log });
  const dashboards = new Dashboards({ storage, accounts, devices, cards, hasAutomation: (id) => automations.has(id) });
  automations.onListChange(() => dashboards.refresh());
  // A hidden device may be removed for good.
  integrations.onChange(() => dashboards.refresh());
  const flows = new Flows({
    integrations,
    discovery,
    transports,
    log,
    lifetimeMs: timeouts?.flowLifetimeMs,
    stepTimeoutMs: timeouts?.flowStepMs,
  });
  const translations = new IntegrationTranslations(installed, log);
  integrations.onCodeChange(() => translations.forget());
  const { github: addresses, index = '', fetch, idleTimeoutMs, timers, previewLifetimeMs } = options.store;
  const github = addresses && new GitHub({ addresses, index, log, ...(fetch && { fetch }), ...(idleTimeoutMs && { idleTimeoutMs }) });
  const blueprints = new Blueprints({ storage, library, automations, github });
  const store = new Store({
    folder: versions,
    github,
    indexSource: index,
    projectRepository: options.update?.repository ?? PROJECT_REPOSITORY,
    shipped,
    broken: community.broken,
    integrations,
    storage,
    state,
    log,
    timers,
    previewLifetimeMs,
  });
  const history = new History({ storage, devices, commands, automations, integrations, state, log, file: options.history });
  const update = new ServerUpdate({
    version: VERSION,
    repository: PROJECT_REPOSITORY,
    installation: undefined,
    dataPath: options.store.path,
    ...options.update,
    github,
    storage,
    store,
    driving: new Driving({ devices, commands, automations, generalStop }),
    generalStop,
    state,
    log,
  });
  const context: ApiContext = {
    accounts,
    state,
    settings,
    networkName,
    devices,
    commands,
    generalStop,
    integrations,
    cards,
    dashboards,
    automations,
    blueprints,
    audio,
    translations,
    store,
    flows,
    discovery,
    history,
    update,
  };
  const gateway = new RealtimeGateway({ state, accounts, devices, dashboards, automations, commands, generalStop, audioClients: audio.clients, log, ...options.realtime });

  const app: App = fastify({
    loggerInstance: log,
    // One line per request would fill the journal for nothing; errors are logged below.
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: MAX_REQUEST_BYTES,
    forceCloseConnections: true,
    // Unknown fields and wrong types are mistakes to report, not to repair silently.
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
  });

  app.setErrorHandler<FastifyError>((error, request, reply) => {
    const described = describeError(error);
    if (described.statusCode >= 500) request.log.error({ err: error, url: request.url }, 'request failed');
    reply.code(described.statusCode).send({ error: described.toJSON() });
  });
  app.setNotFoundHandler((_request, reply) => {
    reply.code(404).send({ error: { code: 'not_found', message: 'Not found' } });
  });
  app.addHook('onRequest', async (_request, reply) => {
    reply.header('x-content-type-options', 'nosniff').header('referrer-policy', 'same-origin');
  });

  // First of all when stopping: devices are made safe while everything they need still works.
  app.addHook('preClose', async () => {
    const released = networkName.close();
    update.close();
    store.close();
    flows.close();
    automations.shutDown();
    await generalStop.shutDown();
    await audio.close();
    await integrations.shutDown();
    await transports.close();
    await Promise.all([
      // Last to be told anything.
      history.close(),
      released,
      Promise.race([Promise.all([store.settled(), update.settled()]), new Promise((resolve) => setTimeout(resolve, STORE_CLOSE_TIMEOUT_MS).unref())]),
    ]);
  });

  app.addHook('onClose', async () => accounts.close());

  // Not before: the name would lead to a server that does not answer.
  app.addHook('onListen', async () => networkName.start((app.server.address() as AddressInfo | null)?.address ?? '127.0.0.1'));

  await app.register(cookie);
  // Before access control: its hooks are what closes the socket of an upgrade request that is refused.
  await app.register(websocket, {
    // As over HTTP: a pattern can hold thousands of points.
    options: { maxPayload: MAX_REQUEST_BYTES },
    // Called first when stopping, so that open sockets do not hold the HTTP server.
    preClose: (done) => {
      gateway.close();
      state.close();
      done();
    },
    errorHandler: (error, socket) => {
      log.debug({ err: error }, 'WebSocket error');
      socket.terminate();
    },
  });
  const routeAccess = installAccessControl(app, accounts, createKnownHosts(options.allowedHosts, () => networkName.host));
  await installOpenApi(app);

  await app.register(
    async (api) => {
      const routes = api as App;
      routes.addHook('onRequest', async (_request, reply) => {
        reply.header('cache-control', 'no-store');
      });
      registerOnboardingRoutes(routes, context);
      registerAuthRoutes(routes, context);
      registerUserRoutes(routes, context);
      registerSystemRoutes(routes);
      registerSettingsRoutes(routes, context);
      registerDeviceRoutes(routes, context);
      registerDashboardRoutes(routes, context);
      registerAutomationRoutes(routes, context);
      registerBlueprintRoutes(routes, context);
      registerCardRoutes(routes, context);
      registerAudioRoutes(routes, context);
      registerSafetyRoutes(routes, context);
      registerIntegrationRoutes(routes, context);
      registerDiscoveryRoutes(routes, context);
      registerStoreRoutes(routes, context);
      registerUpdateRoutes(routes, context);
      registerHistoryRoutes(routes, context);
      registerTranslationRoutes(routes, context);
      registerMcpRoutes(routes, context);

      routes.get('/openapi.json', { config: { access: 'public' }, schema: { hide: true } }, () => app.swagger());

      // Public because the connection authenticates itself, by cookie or by its first message.
      routes.get(
        '/ws',
        { config: { access: 'public' }, websocket: true, preValidation: refuseForeignPage },
        (socket, request) => {
          const isSamePage = checkOrigin(request) === 'same';
          gateway.accept(socket, isSamePage ? recognise(request, accounts) : undefined);
        },
      );
    },
    { prefix: API_PREFIX },
  );

  if (!(await installWebInterface(app, options.interfacePath ?? INTERFACE_PATH))) {
    log.warn('The web interface is not built: only the API is served');
  }
  history.start({ isHeld: update.isSettling });
  // Before the devices: they are not there yet, and their return is then no event.
  automations.start();
  audio.start();
  integrations.start();
  store.start();
  update.start();
  return { app, ...context, routeAccess };
}

/** An expired account is no one, here: it is told why when it asks who it is. */
function recognise(request: Parameters<typeof authenticateCookie>[0], accounts: Accounts): Auth | undefined {
  try {
    return authenticateCookie(request, accounts);
  } catch (error) {
    if (error instanceof ApiError) return undefined;
    throw error;
  }
}

/** Browsers always send Origin when opening a WebSocket, and do not restrict which site may. */
async function refuseForeignPage(request: Parameters<typeof checkOrigin>[0]): Promise<void> {
  if (checkOrigin(request) === 'foreign') {
    throw new ApiError(403, 'bad_origin', 'The Origin header does not match this server');
  }
}

function describeError(error: FastifyError): ApiError {
  if (error instanceof ApiError) return error;
  if (error.validation) return new ApiError(400, 'invalid_request', error.message);
  const statusCode = error.statusCode ?? 500;
  // Errors Fastify raises itself, such as malformed JSON or an oversized body.
  if (statusCode >= 400 && statusCode < 500) return new ApiError(statusCode, 'invalid_request', error.message);
  return new ApiError(500, 'internal_error', 'Internal error');
}
