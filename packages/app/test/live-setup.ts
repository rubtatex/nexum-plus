import type { AutomationDetails, Device, Identity, LogLine, Permission, Scalar, StoreIntegration, StorePreview, StoreState, UpdateOutcome, UpdatePreview, UpdateState } from '@nexumplus/core/api-types';
import { createPinia, setActivePinia } from 'pinia';
import { vi } from 'vitest';
import { useSessionStore } from '../src/stores/session.ts';
import { FakeSocket } from './fake-socket.ts';

/** A browser with fake time and a fake WebSocket. Call in `beforeEach`. */
export function installFakes(): void {
  vi.useFakeTimers();
  setActivePinia(createPinia());
  FakeSocket.instances.length = 0;
  const { CONNECTING, OPEN, CLOSING, CLOSED } = WebSocket;
  vi.stubGlobal('WebSocket', Object.assign(FakeSocket, { CONNECTING, OPEN, CLOSING, CLOSED }));
}

export function removeFakes(): void {
  vi.useRealTimers();
  vi.unstubAllGlobals();
}

export function signIn(...permissions: Permission[]) {
  const session = useSessionStore();
  session.permissions = new Set(permissions);
  session.status = 'signed-in';
  return session;
}

export function fakeIdentity(permissions: Permission[], changes: Partial<Identity> = {}): Identity {
  const restrictions = { devices: null, maxSensitivity: null, ceilings: [] };
  return {
    user: {
      id: '1',
      username: 'a',
      displayName: 'A',
      role: 'custom',
      disabled: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      restrictions,
      expiresAt: null,
      expired: false,
    },
    role: { id: 'custom', name: 'Custom' },
    token: null,
    permissions,
    restrictions,
    expiresAt: null,
    ...changes,
  };
}

/** The id of the last message of that type, to answer it. */
export function sentId(type: string): number {
  return Number(FakeSocket.last.sent.findLast((message) => message.type === type)?.id);
}

export function fakeDevice(id: string, changes: Partial<Device> = {}): Device {
  return {
    id,
    name: id,
    integration: 'virtual',
    entry: 'entry',
    info: {},
    available: true,
    revision: 1,
    attributes: [],
    capabilities: [],
    cards: [],
    adjustments: [],
    userLimits: [],
    keptAtStop: [],
    audio: null,
    access: { configure: true, capabilities: [] },
    ...changes,
  };
}

export function fakeAutomation(id: string, changes: Partial<AutomationDetails> = {}): AutomationDetails {
  return {
    id,
    name: id,
    icon: null,
    kind: 'rules',
    enabled: true,
    starters: null,
    owner: { userId: '1', name: 'A', token: null, status: 'active' },
    revision: 'r1',
    savedAt: '2026-01-01T00:00:00.000Z',
    triggers: 0,
    startLabel: null,
    blueprint: null,
    blueprints: [],
    drives: [],
    confirm: [],
    running: false,
    startRefusal: null,
    mayStop: false,
    text: null,
    content: null,
    problems: null,
    ...changes,
  };
}

export function fakeIntegration(id: string, changes: Partial<StoreIntegration> = {}): StoreIntegration {
  return {
    id,
    name: id,
    description: null,
    source: 'listed',
    repository: `someone/${id}`,
    issuesUrl: `https://github.com/someone/${id}/issues`,
    version: '1.0.0',
    installedAt: '2026-01-01T00:00:00.000Z',
    sha256: 'a'.repeat(64),
    enabled: false,
    error: null,
    entries: 0,
    availableVersion: null,
    availableSince: null,
    updateAvailable: false,
    checkError: null,
    previousVersion: null,
    broken: null,
    operation: null,
    failure: null,
    ...changes,
  };
}

export function fakeStore(integrations: StoreIntegration[] = []): StoreState {
  return {
    index: { source: 'a/b/main/index.json', state: 'ok', readAt: '2026-01-01T00:00:00.000Z', ignored: 0 },
    checks: { automatic: true, running: false, checkedAt: '2026-01-01T00:00:00.000Z', rateLimitedUntil: null },
    updates: integrations.filter(({ updateAvailable }) => updateAvailable).length,
    integrations,
  };
}

export function fakePreview(changes: Partial<StorePreview> = {}): StorePreview {
  return {
    id: 'p1',
    sha256: 'b'.repeat(64),
    size: 2048,
    expiresAt: '2026-01-01T00:15:00.000Z',
    action: 'install',
    integration: { id: 'wave', name: 'Wave', description: null, version: '2.0.0' },
    repository: 'someone/wave',
    listed: true,
    listedRepository: null,
    asks: { transports: ['network'], cards: ['Gauge'], discovery: ['mdns'] },
    checkedAgainst: ['github'],
    release: { tag: 'v2.0.0', publishedAt: '2026-01-01T00:00:00.000Z', notes: '' },
    installedVersion: null,
    enabled: false,
    entries: 0,
    formerRepository: null,
    ...changes,
  };
}

export function fakeUpdate(changes: Partial<UpdateState> = {}): UpdateState {
  return {
    version: '0.1.0',
    installation: 'installer',
    checks: { automatic: true, running: false, checkedAt: '2026-01-01T00:00:00.000Z', rateLimitedUntil: null, error: null },
    available: null,
    previous: null,
    step: null,
    target: null,
    download: null,
    settling: false,
    outcome: null,
    ...changes,
  };
}

export function fakeAvailable(changes: Partial<NonNullable<UpdateState['available']>> = {}): NonNullable<UpdateState['available']> {
  return { version: '0.2.0', publishedAt: '2026-01-01T00:00:00.000Z', notes: 'New.', size: 2048, next: '0.2.0', obstacle: null, ...changes };
}

export function fakeOutcome(changes: Partial<UpdateOutcome> = {}): UpdateOutcome {
  return { result: 'done', kind: 'update', from: '0.1.0', to: '0.2.0', reason: null, message: null, data: 'kept', at: '2026-01-01T00:00:00.000Z', read: false, ...changes };
}

export function fakeUpdatePreview(changes: Partial<UpdatePreview> = {}): UpdatePreview {
  return {
    id: 'u1',
    version: '0.2.0',
    installedVersion: '0.1.0',
    sha256: 'c'.repeat(64),
    size: 2048,
    publishedAt: '2026-01-01T00:00:00.000Z',
    notes: '',
    checkedAgainst: ['release', 'github'],
    nodeVersion: '26.0.0',
    convertsData: false,
    expiresAt: '2026-01-01T00:30:00.000Z',
    blockers: [],
    ...changes,
  };
}

/** What the topic `system/update` says at the same moment. */
export function toUpdateState({ version, installation, checks, available, previous, step, target, download, settling, outcome }: UpdateState): Record<string, Scalar> {
  return {
    version,
    installation,
    automaticCheck: checks.automatic,
    checking: checks.running,
    checkedAt: checks.checkedAt,
    checkError: checks.error,
    rateLimitedUntil: checks.rateLimitedUntil,
    available: available?.version ?? null,
    next: available?.next ?? null,
    obstacle: available?.obstacle ?? null,
    previous: previous?.version ?? null,
    step,
    target,
    'download.received': download?.received ?? null,
    'download.total': download?.total ?? null,
    settling,
    'outcome.result': outcome?.result ?? null,
    'outcome.version': outcome?.to ?? null,
    'outcome.at': outcome?.at ?? null,
    'outcome.read': outcome?.read ?? null,
  };
}

export function fakeLine(id: number, changes: Partial<LogLine> = {}): LogLine {
  const at = new Date(Date.UTC(2026, 0, 1, 12, 0, id)).toISOString();
  return {
    id,
    at,
    until: at,
    kind: 'command',
    growing: false,
    deviceId: 'box',
    deviceName: 'Box',
    capability: 'power',
    capabilityName: 'Power',
    unit: '%',
    first: 5,
    last: 5,
    lowest: 5,
    highest: 5,
    count: 1,
    durationMs: null,
    limitedCount: 0,
    limitedBy: null,
    requested: null,
    failedCount: 0,
    patternPoints: null,
    patternLoop: null,
    patternWith: null,
    by: 'account',
    accountId: '1',
    accountName: 'Ange',
    tokenId: null,
    tokenName: null,
    byAutomationId: null,
    byAutomationName: null,
    trigger: null,
    automationId: null,
    automationName: null,
    run: null,
    outcome: 'accepted',
    code: null,
    ...changes,
  };
}

/** As the topic tells them: what is null is left out. */
export function toLogState(lines: LogLine[], state: Record<string, Scalar> = {}): Record<string, Scalar> {
  const fields = lines.flatMap(({ id, ...line }) =>
    Object.entries(line)
      .filter(([, value]) => value !== null)
      .map(([field, value]) => [`line.${id}.${field}`, value] as const),
  );
  return { recording: true, revision: 1, ...state, ...Object.fromEntries(fields) };
}
