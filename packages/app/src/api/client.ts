import type {
  AdjustmentRequest,
  AccessToken,
  Automation,
  AutomationCheck,
  AutomationCheckRequest,
  AutomationContentRequest,
  AutomationDetails,
  AutomationRole,
  AutomationState,
  Blueprint,
  BlueprintChanges,
  BlueprintDetails,
  BlueprintPreview,
  BlueprintPreviewRequest,
  AudioClient,
  AudioState,
  AudioTargetsRequest,
  AudioTest,
  Blocker,
  ChangePasswordRequest,
  ConfirmPreviewRequest,
  ConfirmUpdateRequest,
  CreateAccessTokenRequest,
  CreateAutomationRequest,
  CreateDashboardRequest,
  CreateRoleRequest,
  CreatedAccessToken,
  CreateUserRequest,
  Dashboard,
  DashboardRole,
  DashboardSummary,
  Device,
  Discovery,
  Entry,
  EraseHistoryRequest,
  ErasedHistory,
  ErrorResponse,
  Flow,
  GiveBackRequest,
  GoBackRequest,
  HistoryPoints,
  HistorySeries,
  HistorySettings,
  Identity,
  Integration,
  IntegrationTranslations,
  LayoutRequest,
  LimitRequest,
  LoginRequest,
  LogLine,
  LogPage,
  ManagedUser,
  McpSettings,
  NetworkName,
  OnboardingRequest,
  OnboardingStatus,
  OpeningDashboard,
  Problem,
  ReturnPreview,
  ReturnRequest,
  Role,
  Safety,
  Settings,
  Setup,
  StartAutomationRequest,
  StartFlowRequest,
  StopSettingRequest,
  StoreIntegration,
  StorePreview,
  StorePreviewRequest,
  StoreState,
  SubmitFlowRequest,
  SystemInfo,
  UpdateAccessTokenRequest,
  UpdateAudioClientRequest,
  UpdateAutomationRequest,
  UpdateBlueprintRequest,
  UpdateCheckSettingsRequest,
  UpdateDashboardRequest,
  UpdateDeviceRequest,
  UpdateHistorySettingsRequest,
  UpdateMcpSettingsRequest,
  UpdateNetworkNameRequest,
  UpdatePreview,
  UpdatePreviewRequest,
  UpdateRoleRequest,
  UpdateSettingsRequest,
  UpdateSetupRequest,
  UpdateState,
  UpdateStoreSettingsRequest,
  UpdateUserRequest,
} from '@nexumplus/core/api-types';
import { serverClock } from './server-clock.ts';

export const API_BASE = '/api/v1';

/** Set when an integration refused a command: the message is then one of its texts. */
export type Refusal = ErrorResponse['error']['refusal'];

/** What only some errors say. */
export interface ErrorDetails {
  refusal?: Refusal;
  path?: string | undefined;
  problems?: readonly Problem[] | undefined;
  blockers?: readonly Blocker[] | undefined;
  version?: string | undefined;
}

/** `code` is the server's error code, or `unreachable` when there was no usable answer. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly refusal: Refusal;
  /** Which part of what was sent is wrong, as a JSON pointer. */
  readonly path: string | undefined;
  /** Everything wrong with the automation that was sent. */
  readonly problems: readonly Problem[];
  /** What has to end before the server may restart. */
  readonly blockers: readonly Blocker[];
  /** The version to install first. */
  readonly version: string | undefined;

  constructor(status: number, code: string, message: string, { refusal, path, problems = [], blockers = [], version }: ErrorDetails = {}) {
    super(message);
    this.problems = problems;
    this.blockers = blockers;
    this.version = version;
    this.refusal = refusal;
    this.path = path;
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/** Parameters of an address. Those that are undefined are left out, and a list is repeated. */
type Query = Record<string, string | number | readonly string[] | undefined>;

function withQuery(path: string, query: Query): string {
  const parameters = Object.entries(query).flatMap(([name, value]) =>
    value === undefined ? [] : [value].flat().map((one) => [name, String(one)]),
  );
  return parameters.length > 0 ? `${path}?${new URLSearchParams(parameters).toString()}` : path;
}

/** What to read of the log. Filters add up. */
export interface LogRequest {
  device?: string | undefined;
  capability?: string | undefined;
  account?: string | undefined;
  token?: string | undefined;
  automation?: string | undefined;
  kind?: readonly LogLine['kind'][] | undefined;
  outcome?: readonly NonNullable<LogLine['outcome']>[] | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

export interface PointsRequest extends Pick<HistorySeries, 'device' | 'source' | 'key'> {
  from: string;
  to: string;
  points: number;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApiClientOptions {
  fetch?: typeof fetch;
  /** Called with the code of the server when the session, or the account it belongs to, is over. */
  onUnauthenticated?: (code: string) => void;
}

const SESSION_OVER: ReadonlySet<string> = new Set(['unauthenticated', 'account_expired']);

/** Signing in to an expired account is refused with the same code, but not as a missing session. */
export function isSessionOver({ status, code }: ApiError): boolean {
  return status === 401 && SESSION_OVER.has(code);
}

export function createApiClient(options: ApiClientOptions = {}) {
  async function request<T>(method: Method, path: string, body?: object): Promise<T> {
    let response: Response;
    let text: string;
    const sentAt = Date.now();
    try {
      response = await (options.fetch ?? fetch)(API_BASE + path, {
        method,
        ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      });
      serverClock.noteDate(Date.parse(response.headers.get('date') ?? ''), sentAt);
      text = await response.text();
    } catch (error) {
      throw new ApiError(0, 'unreachable', error instanceof Error ? error.message : 'Network error');
    }

    const data = parseJson(text);
    if (response.ok) {
      if (data === undefined && text !== '') throw new ApiError(0, 'unreachable', 'Unexpected answer');
      return data as T;
    }
    const failure = toApiError(response.status, data);
    if (isSessionOver(failure)) options.onUnauthenticated?.(failure.code);
    throw failure;
  }

  const id = encodeURIComponent;

  return {
    onboarding: {
      status: () => request<OnboardingStatus>('GET', '/onboarding'),
      complete: (body: OnboardingRequest) => request<Identity>('POST', '/onboarding', body),
    },
    auth: {
      login: (body: LoginRequest) => request<Identity>('POST', '/auth/login', body),
      logout: () => request<void>('POST', '/auth/logout'),
      me: () => request<Identity>('GET', '/auth/me'),
      changePassword: (body: ChangePasswordRequest) => request<void>('PUT', '/auth/password', body),
    },
    tokens: {
      list: () => request<AccessToken[]>('GET', '/auth/tokens'),
      create: (body: CreateAccessTokenRequest) => request<CreatedAccessToken>('POST', '/auth/tokens', body),
      update: (tokenId: string, body: UpdateAccessTokenRequest) =>
        request<AccessToken>('PATCH', `/auth/tokens/${id(tokenId)}`, body),
      revoke: (tokenId: string) => request<void>('DELETE', `/auth/tokens/${id(tokenId)}`),
    },
    users: {
      list: () => request<ManagedUser[]>('GET', '/users'),
      create: (body: CreateUserRequest) => request<ManagedUser>('POST', '/users', body),
      update: (userId: string, body: UpdateUserRequest) =>
        request<ManagedUser>('PATCH', `/users/${id(userId)}`, body),
      delete: (userId: string) => request<void>('DELETE', `/users/${id(userId)}`),
      tokens: (userId: string) => request<AccessToken[]>('GET', `/users/${id(userId)}/tokens`),
      revokeToken: (userId: string, tokenId: string) =>
        request<void>('DELETE', `/users/${id(userId)}/tokens/${id(tokenId)}`),
    },
    roles: {
      list: () => request<Role[]>('GET', '/roles'),
      create: (body: CreateRoleRequest) => request<Role>('POST', '/roles', body),
      update: (roleId: string, body: UpdateRoleRequest) => request<Role>('PATCH', `/roles/${id(roleId)}`, body),
      delete: (roleId: string) => request<void>('DELETE', `/roles/${id(roleId)}`),
    },
    system: { info: () => request<SystemInfo>('GET', '/system/info') },
    /** Of the server itself. */
    update: {
      read: () => request<UpdateState>('GET', '/system/update'),
      check: () => request<UpdateState>('POST', '/system/update/check'),
      updateSettings: (body: UpdateCheckSettingsRequest) => request<UpdateState>('PATCH', '/system/update/settings', body),
      /** Lasts as long as the download. */
      preview: (body: UpdatePreviewRequest) => request<UpdatePreview>('POST', '/system/update/previews', body),
      confirm: (previewId: string, body: ConfirmUpdateRequest) =>
        request<UpdateState>('POST', `/system/update/previews/${id(previewId)}/confirm`, body),
      forget: (previewId: string) => request<void>('DELETE', `/system/update/previews/${id(previewId)}`),
      describeReturn: () => request<ReturnPreview>('GET', '/system/update/return'),
      goBack: (body: ReturnRequest) => request<UpdateState>('POST', '/system/update/return', body),
      noteOutcomeRead: () => request<UpdateState>('POST', '/system/update/outcome/read'),
    },
    settings: {
      read: () => request<Settings>('GET', '/settings'),
      update: (body: UpdateSettingsRequest) => request<Settings>('PATCH', '/settings', body),
      networkName: () => request<NetworkName>('GET', '/settings/network-name'),
      updateNetworkName: (body: UpdateNetworkNameRequest) => request<NetworkName>('PATCH', '/settings/network-name', body),
    },
    mcp: {
      settings: () => request<McpSettings>('GET', '/mcp/settings'),
      updateSettings: (body: UpdateMcpSettingsRequest) => request<McpSettings>('PATCH', '/mcp/settings', body),
    },
    setup: {
      read: () => request<Setup>('GET', '/setup'),
      update: (body: UpdateSetupRequest) => request<Setup>('PATCH', '/setup', body),
    },
    devices: {
      list: () => request<Device[]>('GET', '/devices'),
      read: (deviceId: string) => request<Device>('GET', `/devices/${id(deviceId)}`),
      update: (deviceId: string, body: UpdateDeviceRequest) =>
        request<Device>('PATCH', `/devices/${id(deviceId)}`, body),
      delete: (deviceId: string) => request<void>('DELETE', `/devices/${id(deviceId)}`),
      limit: (deviceId: string, capability: string, body: LimitRequest) =>
        request<Device>('PUT', `/devices/${id(deviceId)}/limits/${id(capability)}`, body),
      adjust: (deviceId: string, capability: string, body: AdjustmentRequest) =>
        request<Device>('PUT', `/devices/${id(deviceId)}/adjustments/${id(capability)}`, body),
      setStop: (deviceId: string, capability: string, body: StopSettingRequest) =>
        request<Device>('PUT', `/devices/${id(deviceId)}/general-stop/${id(capability)}`, body),
      setAudio: (deviceId: string, body: AudioTargetsRequest) => request<Device>('PUT', `/devices/${id(deviceId)}/audio`, body),
    },
    audio: {
      /** Makes the server look again at the outputs of its machine. */
      read: () => request<AudioState>('GET', '/audio'),
      setDefault: (body: AudioTargetsRequest) => request<AudioState>('PUT', '/audio/default', body),
      test: (body: AudioTargetsRequest) => request<AudioTest>('POST', '/audio/test', body),
      clients: () => request<AudioClient[]>('GET', '/audio/clients'),
      renameClient: (clientId: string, body: UpdateAudioClientRequest) =>
        request<AudioClient>('PATCH', `/audio/clients/${id(clientId)}`, body),
      forgetClient: (clientId: string) => request<void>('DELETE', `/audio/clients/${id(clientId)}`),
    },
    dashboards: {
      read: (dashboardId: string) => request<Dashboard>('GET', `/dashboards/${id(dashboardId)}`),
      create: (body: CreateDashboardRequest) => request<Dashboard>('POST', '/dashboards', body),
      update: (dashboardId: string, body: UpdateDashboardRequest) =>
        request<Dashboard>('PATCH', `/dashboards/${id(dashboardId)}`, body),
      setLayout: (dashboardId: string, body: LayoutRequest) =>
        request<Dashboard>('PUT', `/dashboards/${id(dashboardId)}/layout`, body),
      reorder: (order: string[]) => request<DashboardSummary[]>('PUT', '/dashboards/order', { order }),
      delete: (dashboardId: string) => request<void>('DELETE', `/dashboards/${id(dashboardId)}`),
      roles: () => request<DashboardRole[]>('GET', '/dashboard-roles'),
      openOn: (dashboard: string | null) => request<OpeningDashboard>('PUT', '/auth/opening-dashboard', { dashboard }),
    },
    automations: {
      list: () => request<Automation[]>('GET', '/automations'),
      read: (automation: string) => request<AutomationDetails>('GET', `/automations/${id(automation)}`),
      create: (body: CreateAutomationRequest) => request<AutomationDetails>('POST', '/automations', body),
      setContent: (automation: string, body: AutomationContentRequest) =>
        request<AutomationDetails>('PUT', `/automations/${id(automation)}/content`, body),
      update: (automation: string, body: UpdateAutomationRequest) =>
        request<AutomationDetails>('PATCH', `/automations/${id(automation)}`, body),
      delete: (automation: string) => request<void>('DELETE', `/automations/${id(automation)}`),
      check: (body: AutomationCheckRequest) => request<AutomationCheck>('POST', '/automation-check', body),
      roles: () => request<AutomationRole[]>('GET', '/automation-roles'),
      start: (automation: string, body: StartAutomationRequest) =>
        request<AutomationState>('POST', `/automations/${id(automation)}/start`, body),
      stop: (automation: string) => request<AutomationState>('POST', `/automations/${id(automation)}/stop`),
      giveBack: (automation: string, body: GiveBackRequest) =>
        request<AutomationState>('POST', `/automations/${id(automation)}/give-back`, body),
      detach: (automation: string, revision: string) => request<AutomationDetails>('POST', `/automations/${id(automation)}/detach`, { revision }),
    },
    blueprints: {
      list: () => request<Blueprint[]>('GET', '/blueprints'),
      read: (blueprint: string) => request<BlueprintDetails>('GET', `/blueprints/${id(blueprint)}`),
      preview: (body: BlueprintPreviewRequest) => request<BlueprintPreview>('POST', '/blueprint-previews', body),
      create: (text: string) => request<BlueprintDetails>('POST', '/blueprints', { text }),
      /** `hash`: of the text that was shown. */
      import: (address: string, hash: string) => request<BlueprintDetails>('POST', '/blueprint-imports', { address, hash }),
      /** With another text or, without one, with what is now at its address. */
      compare: (blueprint: string, text?: string) =>
        request<BlueprintChanges>('POST', `/blueprints/${id(blueprint)}/compare`, text === undefined ? {} : { text }),
      update: (blueprint: string, body: UpdateBlueprintRequest) => request<BlueprintDetails>('PUT', `/blueprints/${id(blueprint)}`, body),
      delete: (blueprint: string, detach = false) => request<void>('DELETE', `/blueprints/${id(blueprint)}${detach ? '?automations=detach' : ''}`),
    },
    /** For when the WebSocket is not there. */
    safety: {
      stop: () => request<Safety>('POST', '/safety/stop'),
      release: () => request<Safety>('POST', '/safety/release'),
    },
    integrations: {
      list: () => request<Integration[]>('GET', '/integrations'),
      setEnabled: (integrationId: string, enabled: boolean) =>
        request<Integration>('PATCH', `/integrations/${id(integrationId)}`, { enabled }),
    },
    store: {
      read: () => request<StoreState>('GET', '/store'),
      check: () => request<StoreState>('POST', '/store/check'),
      updateSettings: (body: UpdateStoreSettingsRequest) => request<StoreState>('PATCH', '/store/settings', body),
      /** Lasts as long as the download. */
      preview: (body: StorePreviewRequest) => request<StorePreview>('POST', '/store/previews', body),
      confirm: (previewId: string, body: ConfirmPreviewRequest) =>
        request<StoreIntegration>('POST', `/store/previews/${id(previewId)}/confirm`, body),
      forget: (previewId: string) => request<void>('DELETE', `/store/previews/${id(previewId)}`),
      goBack: (integrationId: string, body: GoBackRequest) =>
        request<StoreIntegration>('POST', `/store/integrations/${id(integrationId)}/go-back`, body),
      remove: (integrationId: string, entries: 'keep' | 'forget') =>
        request<StoreState>('DELETE', `/store/integrations/${id(integrationId)}?entries=${entries}`),
    },
    translations: { read: (language: string) => request<IntegrationTranslations>('GET', `/translations/${language}`) },
    entries: {
      list: () => request<Entry[]>('GET', '/entries'),
      reload: (entryId: string) => request<Entry>('POST', `/entries/${id(entryId)}/reload`),
      delete: (entryId: string) => request<void>('DELETE', `/entries/${id(entryId)}`),
    },
    flows: {
      start: (body: StartFlowRequest) => request<Flow>('POST', '/flows', body),
      read: (flowId: string) => request<Flow>('GET', `/flows/${id(flowId)}`),
      submit: (flowId: string, body: SubmitFlowRequest) => request<Flow>('POST', `/flows/${id(flowId)}`, body),
      cancel: (flowId: string) => request<void>('DELETE', `/flows/${id(flowId)}`),
    },
    log: {
      read: (query: LogRequest & { limit: number; before?: number }) => request<LogPage>('GET', withQuery('/log', { ...query })),
    },
    history: {
      series: (device: string) => request<HistorySeries[]>('GET', withQuery('/history/series', { device })),
      points: (query: PointsRequest) => request<HistoryPoints>('GET', withQuery('/history/points', { ...query })),
      settings: () => request<HistorySettings>('GET', '/history/settings'),
      updateSettings: (body: UpdateHistorySettingsRequest) => request<HistorySettings>('PATCH', '/history/settings', body),
      erase: (body: EraseHistoryRequest) => request<ErasedHistory>('POST', '/history/erase', body),
    },
    discovery: {
      list: () => request<Discovery>('GET', '/discovery'),
      setIgnored: (itemId: string, ignored: boolean) =>
        request<Discovery>('PATCH', `/discovery/${id(itemId)}`, { ignored }),
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function toApiError(status: number, data: unknown): ApiError {
  const error = (data as Partial<ErrorResponse> | undefined)?.error;
  if (typeof error?.code === 'string') {
    return new ApiError(status, error.code, error.message, error);
  }
  // Not from the core: typically a proxy whose target is down.
  return new ApiError(status, 'unreachable', `Unexpected answer (HTTP ${status})`);
}
