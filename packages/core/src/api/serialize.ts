import type { Accounts, Auth, Role } from '../access/accounts.ts';
import { ceilingFor, refusalFor } from '../access/command-rights.ts';
import { isDeviceGiven, type Rights } from '../access/restrictions.ts';
import { isPermission } from '../access/permissions.ts';
import type { Audio } from '../audio/audio.ts';
import type { ClientView } from '../audio/clients.ts';
import type { Device } from '../devices/device.ts';
import type { HistoryStatus, LogPage } from '../history/history.ts';
import type { PointsAnswer, SeriesInfo, SeriesRange } from '../history/model.ts';
import type { IntegrationCards } from '../integrations/cards.ts';
import type { FlowView } from '../integrations/flows.ts';
import type { EntryView, IntegrationView } from '../integrations/manager.ts';
import type { AccessTokenRecord, UserRecord } from '../storage/storage.ts';
import type { PreviewView, StoreItem, StoreView } from '../store/store.ts';
import type { ReturnPreview, UpdatePreview, UpdateView } from '../update/update.ts';
import type * as api from './types.ts';

export function toUser(user: UserRecord): api.User {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.roleId,
    disabled: user.disabled,
    createdAt: new Date(user.createdAt).toISOString(),
    restrictions: user.restrictions,
    expiresAt: toTime(user.expiresAt),
    expired: isPast(user.expiresAt),
  };
}

export function toManagedUser(user: UserRecord, accounts: Accounts, caller: Auth): api.ManagedUser {
  return { ...toUser(user), manageable: accounts.mayManage(caller, user) };
}

export function toIdentity(auth: Auth): api.Identity {
  const { user, role, credential, tokenName } = auth;
  return {
    user: toUser(user),
    role,
    token: tokenName === null ? null : { id: credential.id, name: tokenName },
    ...toRights(auth),
  };
}

function toRights({ permissions, restrictions, expiresAt }: Rights) {
  return { permissions: [...permissions], restrictions, expiresAt: toTime(expiresAt) };
}

export function toRole(role: Role, accounts: Accounts, caller: Auth): api.Role {
  return {
    id: role.id,
    name: role.name,
    permissions: [...role.permissions],
    provided: role.provided,
    users: accounts.countUsersOf(role.id),
    grantable: accounts.mayManage(caller, role),
  };
}

/** The part of a request that restricts an account or a token, with times as the server keeps them. */
export function toGrant({ restrictions, expiresAt }: Pick<api.UpdateUserRequest, 'restrictions' | 'expiresAt'>) {
  return { restrictions, expiresAt: typeof expiresAt === 'string' ? Date.parse(expiresAt) : expiresAt };
}

function toTime(time: number | null): string | null {
  return time === null ? null : new Date(time).toISOString();
}

function isPast(time: number | null): boolean {
  return time !== null && time <= Date.now();
}

export function toAccessToken(token: AccessTokenRecord, owner: UserRecord, accounts: Accounts): api.AccessToken {
  return {
    id: token.id,
    kind: token.kind,
    name: token.name,
    createdAt: new Date(token.createdAt).toISOString(),
    lastUsedAt: toTime(token.lastUsedAt),
    permissions: token.permissions.filter(isPermission),
    restrictions: token.restrictions,
    expiresAt: toTime(token.expiresAt),
    expired: isPast(token.expiresAt),
    effective: toRights(accounts.rightsOfToken(token, owner)),
  };
}

/** What the caller may do with a device. The same everywhere it is told. */
export function toDeviceAccess(device: Device, auth: Auth): api.Device['access'] {
  return {
    configure: auth.permissions.has('devices.configure') && isDeviceGiven(auth.restrictions, device.id),
    capabilities: device.descriptor.capabilities.map((capability) => {
      const ceiling = ceilingFor({ auth, device, capability });
      return {
        capability: capability.key,
        refusal: refusalFor({ auth, device, capability }),
        max: ceiling?.max ?? null,
        maxFrom: ceiling?.source ?? null,
      };
    }),
  };
}

export function toDevice(device: Device, auth: Auth, cards: IntegrationCards): api.Device {
  const { info, attributes, capabilities } = device.descriptor;
  return {
    id: device.id,
    name: device.name,
    integration: device.integrationId,
    entry: device.entryId,
    info,
    available: device.available,
    revision: device.revision,
    attributes,
    capabilities,
    cards: cards.of(device.integrationId, device.descriptor),
    adjustments: device.adjustments,
    userLimits: device.userLimits,
    keptAtStop: device.keptAtStop,
    audio: device.descriptor.playsAudio ? { targets: device.audioTargets } : null,
    access: toDeviceAccess(device, auth),
  };
}

export function toAudio(audio: Audio): api.AudioState {
  const { targets, isChosen } = audio.readDefault();
  return { outputs: audio.list(), default: { targets, chosen: isChosen } };
}

export function toAudioClient({ id, name, userId, isConnected, lastSeenAt }: ClientView, accounts: Accounts): api.AudioClient {
  return {
    id,
    output: `client:${id}`,
    name,
    account: { id: userId, name: accounts.getUser(userId).displayName },
    connected: isConnected,
    lastSeenAt: new Date(lastSeenAt).toISOString(),
  };
}

export function toIntegration({ manifest, enabled, error, entries }: IntegrationView): api.Integration {
  return {
    id: manifest.id,
    name: manifest.name,
    description: manifest.description ?? null,
    version: manifest.version,
    official: manifest.official,
    enabled,
    error,
    entries,
  };
}

/** The data of the entry stays out: it may hold secrets. */
export function toEntry({ record, status, error, errorCode, deviceIds }: EntryView): api.Entry {
  return {
    id: record.id,
    integration: record.integrationId,
    title: record.title,
    status,
    error,
    errorCode,
    devices: deviceIds,
    createdAt: new Date(record.createdAt).toISOString(),
  };
}

export function toFlow(flow: FlowView): api.Flow {
  return flow.type === 'created' ? { ...flow, entry: toEntry(flow.entry) } : flow;
}

export function toStoreIntegration(item: StoreItem): api.StoreIntegration {
  return { ...item, installedAt: toTime(item.installedAt), availableSince: toTime(item.availableSince) };
}

export function toStore({ index, checks, updates, integrations }: StoreView): api.StoreState {
  return {
    index: { ...index, readAt: toTime(index.readAt) },
    checks: { ...checks, checkedAt: toTime(checks.checkedAt), rateLimitedUntil: toTime(checks.rateLimitedUntil) },
    updates,
    integrations: integrations.map(toStoreIntegration),
  };
}

export function toUpdate({ checks, available, previous, outcome, ...view }: UpdateView): api.UpdateState {
  return {
    ...view,
    checks: { ...checks, checkedAt: toTime(checks.checkedAt), rateLimitedUntil: toTime(checks.rateLimitedUntil) },
    available: available && { ...available, publishedAt: toTime(available.publishedAt) },
    previous: previous && { version: previous.version, savedAt: new Date(previous.savedAt).toISOString() },
    outcome: outcome && { ...outcome, at: new Date(outcome.at).toISOString() },
  };
}

export function toUpdatePreview({ publishedAt, expiresAt, ...preview }: UpdatePreview): api.UpdatePreview {
  return { ...preview, publishedAt: toTime(publishedAt), expiresAt: new Date(expiresAt).toISOString() };
}

export function toReturnPreview({ savedAt, ...preview }: ReturnPreview): api.ReturnPreview {
  return { ...preview, savedAt: new Date(savedAt).toISOString() };
}

export function toStorePreview({ manifest, release, expiresAt, ...view }: PreviewView): api.StorePreview {
  const { id, name, description = null, version, transports = [], cards = [], discovery = [] } = manifest;
  return {
    ...view,
    expiresAt: new Date(expiresAt).toISOString(),
    integration: { id, name, description, version },
    asks: {
      transports,
      cards: cards.map((card) => card.name),
      discovery: [...new Set(discovery.map(({ source }) => source))],
    },
    release: { ...release, publishedAt: toTime(release.publishedAt) },
  };
}

export function toLogPage({ lines, next }: LogPage): api.LogPage {
  return {
    lines: lines.map(({ line: { id, at, until, kind, ...line }, isGrowing }) => ({
      id,
      at: new Date(at).toISOString(),
      until: new Date(until).toISOString(),
      kind,
      growing: isGrowing,
      ...line,
    })),
    next,
  };
}

export const toSeries = ({ firstAt, lastAt, ...series }: SeriesRange): api.HistorySeries => ({
  ...series,
  firstAt: new Date(firstAt).toISOString(),
  lastAt: new Date(lastAt).toISOString(),
});

export const toPoints = ({ series, stepMs, points }: PointsAnswer & { series: SeriesInfo }): api.HistoryPoints => ({
  series: { device: series.device, source: series.source, key: series.key, name: series.name, kind: series.kind, unit: series.unit, min: series.min, max: series.max },
  stepMs,
  points: points.map((point) => ({ ...point, at: new Date(point.at).toISOString() })),
});

export const toHistorySettings = ({ oldestLineAt, oldestPointAt, ...status }: HistoryStatus): api.HistorySettings => ({
  ...status,
  oldestLineAt: toTime(oldestLineAt),
  oldestPointAt: toTime(oldestPointAt),
});
