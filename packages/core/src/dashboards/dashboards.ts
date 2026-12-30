import type { Accounts, Auth } from '../access/accounts.ts';
import { ApiError } from '../api/errors.ts';
import { DASHBOARD_LIMITS } from '../api/limits.ts';
import type { Dashboard, DashboardRole, OpeningDashboard } from '../api/types.ts';
import { firstFreeId, toReadableId } from '../devices/ids.ts';
import { findKnownDevice } from '../devices/known.ts';
import type { DeviceRegistry } from '../devices/registry.ts';
import type { IntegrationCards } from '../integrations/cards.ts';
import type { TopicState } from '../state/topic-state.ts';
import type { DashboardRecord, DashboardSection, Storage } from '../storage/storage.ts';
import {
  acceptSections,
  generateSections,
  referencesOf,
  revisionOf,
  showSections,
  toText,
  type Missing,
  type Reference,
  type SentSection,
} from './layout.ts';

export interface NewDashboard {
  name: string;
  icon?: string | null | undefined;
  roles?: string[] | null | undefined;
  copyOf?: string | undefined;
}

export interface DashboardsOptions {
  storage: Storage;
  accounts: Accounts;
  devices: DeviceRegistry;
  cards: IntegrationCards;
  hasAutomation: (id: string) => boolean;
}

/**
 * Screens made of cards, common to all accounts. They only arrange: what someone may do with a device never
 * depends on them. Layouts name things that may go away and come back, so what is missing is told at each
 * reading rather than removed.
 */
export class Dashboards {
  readonly #storage: Storage;
  readonly #accounts: Accounts;
  readonly #devices: DeviceRegistry;
  readonly #cards: IntegrationCards;
  readonly #hasAutomation: (id: string) => boolean;
  readonly #listeners = new Set<() => void>();
  /** As they are shown at the moment. Made when someone looks, and again after a change. */
  #shown: readonly Dashboard[] | undefined;

  constructor({ storage, accounts, devices, cards, hasAutomation }: DashboardsOptions) {
    this.#storage = storage;
    this.#accounts = accounts;
    this.#devices = devices;
    this.#cards = cards;
    this.#hasAutomation = hasAutomation;
    devices.onChange(() => this.refresh());
    accounts.onRoleDeleted(() => this.refresh());
  }

  /** Called when what someone sees of dashboards may have changed, except by a change of their own rights. */
  onChange(listener: () => void): void {
    this.#listeners.add(listener);
  }

  /** Call when what dashboards name may have come or gone. */
  refresh(): void {
    this.#shown = undefined;
    for (const listener of this.#listeners) listener();
  }

  /** Those the caller sees, in order. */
  list(auth: Auth): Dashboard[] {
    // Seeing them all goes with the account: it is no right, so a token without `dashboards.edit` loses nothing.
    const seesAll = this.#accounts.rightsOf(auth.user).permissions.has('dashboards.edit');
    return this.#all().filter(({ roles }) => seesAll || roles === null || roles.includes(auth.role.id));
  }

  /** One that the caller does not see does not exist for them. */
  get(auth: Auth, id: string): Dashboard {
    const dashboard = this.list(auth).find((candidate) => candidate.id === id);
    if (!dashboard) throw unknownDashboard(404);
    return dashboard;
  }

  /** What the live topic holds for the caller. */
  toTopic(auth: Auth): TopicState {
    const state: TopicState = { opens: this.openingOf(auth).opens };
    for (const [order, { id, name, icon, roles, automatic, revision }] of this.list(auth).entries()) {
      state[`${id}.name`] = name;
      state[`${id}.icon`] = icon;
      state[`${id}.order`] = order;
      state[`${id}.roles`] = roles && roles.join(' ');
      state[`${id}.automatic`] = automatic;
      state[`${id}.revision`] = revision;
    }
    return state;
  }

  // --- Changes. Whoever asks holds `dashboards.edit`, and so sees them all.

  create({ name, icon, roles, copyOf }: NewDashboard): Dashboard {
    const id = this.#change((records) => {
      if (records.length >= DASHBOARD_LIMITS.dashboards) {
        throw new ApiError(409, 'too_many_dashboards', `There can be at most ${DASHBOARD_LIMITS.dashboards} dashboards`);
      }
      const model = records.find((record) => record.id === copyOf);
      if (copyOf !== undefined && !model) throw unknownDashboard(400, '/copyOf');
      this.#requireRoles(roles);
      const id = firstFreeId(toReadableId(name, 'dashboard'), (candidate) => !records.some((record) => record.id === candidate));
      this.#storage.dashboards.insert({
        id,
        name: name.trim(),
        icon: icon === undefined ? (model?.icon ?? null) : icon,
        roles: roles === undefined ? (model?.roles ?? null) : roles,
        // What the original has lost comes along, and may come back in both.
        sections: model ? model.sections : [],
      });
      return id;
    });
    return this.#require(id);
  }

  update(id: string, { name, icon, roles }: Omit<Partial<NewDashboard>, 'copyOf'>): Dashboard {
    this.#change((records) => {
      const record = findRecord(records, id);
      this.#requireRoles(roles);
      this.#storage.dashboards.update({
        ...record,
        name: name?.trim() ?? record.name,
        icon: icon === undefined ? record.icon : icon,
        roles: roles === undefined ? record.roles : roles,
      });
    });
    return this.#require(id);
  }

  /** `sections` null makes it automatic. `revision` is the one the caller started from. */
  setLayout(id: string, revision: string, sections: readonly SentSection[] | null): Dashboard {
    this.#change((records) => {
      const record = findRecord(records, id);
      if (this.#require(id).revision !== revision) {
        throw new ApiError(409, 'layout_changed', 'This dashboard changed meanwhile: read it again');
      }
      const accepted = sections && acceptSections(sections);
      if (accepted) this.#requireReferences(accepted, record.sections ?? []);
      this.#storage.dashboards.update({ ...record, sections: accepted });
    });
    return this.#require(id);
  }

  reorder(order: readonly string[]): void {
    this.#change((records) => {
      if (order.length !== records.length || !records.every(({ id }) => order.includes(id))) {
        throw new ApiError(409, 'dashboards_changed', 'The order must have every dashboard, once');
      }
      this.#storage.dashboards.reorder(order);
    });
  }

  delete(id: string): void {
    this.#change((records) => {
      findRecord(records, id);
      if (records.length === 1) throw new ApiError(409, 'last_dashboard', 'There must be at least one dashboard');
      this.#storage.dashboards.delete(id);
    });
  }

  /** The roles a dashboard can be shown to. */
  listRoles(): DashboardRole[] {
    return this.#accounts.listRoles().map(({ id, name }) => ({ id, name }));
  }

  // --- The one an account opens on

  openingOf(auth: Auth): OpeningDashboard {
    const chosen = this.#storage.dashboards.getOpening(auth.user.id) ?? null;
    const visible = this.list(auth);
    // A choice that is out of sight stays, for the day it is back.
    return { chosen, opens: visible.find(({ id }) => id === chosen)?.id ?? visible[0]?.id ?? null };
  }

  chooseOpening(auth: Auth, id: string | null): OpeningDashboard {
    if (id !== null) this.get(auth, id);
    this.#storage.dashboards.setOpening(auth.user.id, id);
    for (const listener of this.#listeners) listener();
    return this.openingOf(auth);
  }

  // ---

  #change<T>(work: (records: DashboardRecord[]) => T): T {
    const result = this.#storage.transaction(() => work(this.#storage.dashboards.list()));
    this.refresh();
    return result;
  }

  #all(): readonly Dashboard[] {
    return (this.#shown ??= this.#storage.dashboards.list().map((record) => this.#show(record)));
  }

  #require(id: string): Dashboard {
    return findRecord(this.#all(), id);
  }

  #show({ sections: composed, ...record }: DashboardRecord): Dashboard {
    const kept = composed ?? generateSections(this.#devices.list().map(({ id }) => id));
    const sections = showSections(kept, (reference) => this.#missingOf(reference));
    const automatic = composed === null;
    return { ...record, automatic, revision: revisionOf(automatic, sections), sections };
  }

  #missingOf(reference: Reference): Missing {
    if (reference.kind === 'automation') return this.#isKnown(reference) ? null : 'automation';
    // Hidden with its integration, or removed.
    if (!this.#devices.find(reference.device)) return this.#storage.devices.get(reference.device) ? 'integration' : 'device';
    return this.#isKnown(reference) ? null : reference.kind;
  }

  /** Whether the device has it, hidden or not. */
  #isKnown(reference: Reference): boolean {
    if (reference.kind === 'automation') return this.#hasAutomation(reference.automation);
    const device = findKnownDevice(this.#devices, this.#storage, reference.device);
    if (!device || reference.kind === 'device') return device !== undefined;
    const { attributes, capabilities } = device.descriptor;
    const among = {
      attribute: () => attributes,
      capability: () => capabilities,
      card: () => this.#cards.of(device.integrationId, device.descriptor),
    }[reference.kind]();
    return among.some(({ key }) => key === reference.key);
  }

  /** What a layout already named may stay, there or not: whoever moves a card must not have to give up another. */
  #requireReferences(sections: readonly DashboardSection[], before: readonly DashboardSection[]): void {
    const kept = new Set([...referencesOf(before)].map(([reference]) => toText(reference)));
    for (const [reference, path] of referencesOf(sections)) {
      if (kept.has(toText(reference)) || this.#isKnown(reference)) continue;
      if (reference.kind === 'automation') {
        throw new ApiError(400, 'unknown_automation', `No such automation: ${reference.automation} (${path})`, { path });
      }
      const isDeviceKnown = this.#isKnown({ kind: 'device', device: reference.device });
      if (reference.kind === 'device' || !isDeviceKnown) {
        throw new ApiError(400, 'unknown_device', `No such device: ${reference.device} (${path})`, { path });
      }
      const message = `"${reference.device}" has no ${reference.kind} "${reference.key}" (${path})`;
      throw new ApiError(400, `unknown_${reference.kind}`, message, { path });
    }
  }

  #requireRoles(ids: readonly string[] | null | undefined): void {
    const known = new Set(this.#accounts.listRoles().map(({ id }) => id));
    for (const [index, id] of (ids ?? []).entries()) {
      if (!known.has(id)) throw new ApiError(400, 'unknown_role', `No such role: ${id}`, { path: `/roles/${index}` });
    }
  }
}

function findRecord<Record extends { id: string }>(records: readonly Record[], id: string): Record {
  const record = records.find((candidate) => candidate.id === id);
  if (!record) throw unknownDashboard(404);
  return record;
}

function unknownDashboard(statusCode: number, path?: string): ApiError {
  return new ApiError(statusCode, 'unknown_dashboard', 'No such dashboard', path === undefined ? {} : { path });
}
