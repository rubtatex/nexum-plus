import { randomUUID } from 'node:crypto';
import {
  TransportError,
  type DeviceDescriptor,
  type DeviceDriver,
  type DeviceHandle,
  type EntryContext,
  type Integration,
  type IntegrationManifest,
  type JsonObject,
  type Teardown,
} from '@nexumplus/sdk';
import type { FastifyBaseLogger } from 'fastify';
import { ApiError } from '../api/errors.ts';
import type { Audio, AudioScope } from '../audio/audio.ts';
import type { Device } from '../devices/device.ts';
import type { DeviceRegistry } from '../devices/registry.ts';
import type { EntryRecord, Storage } from '../storage/storage.ts';
import { loadIntegration } from './loader.ts';
import type { TransportHub, TransportScope } from '../transports/transport-hub.ts';
import type { InstalledIntegration } from './manifests.ts';

const SETUP_TIMEOUT_MS = 15_000;
const TEARDOWN_TIMEOUT_MS = 1_000;

export type EntryStatus = 'disabled' | 'setting_up' | 'ready' | 'failed';

export interface IntegrationView {
  manifest: IntegrationManifest;
  enabled: boolean;
  /** Why its code could not be loaded. */
  error: string | null;
  entries: number;
}

export interface EntryView {
  record: EntryRecord;
  status: EntryStatus;
  /** Why it could not be set up. */
  error: string | null;
  /** What went wrong with a port or a link, if that is why. */
  errorCode: string | null;
  deviceIds: string[];
}

export interface NewEntry {
  title: string;
  data: JsonObject;
  uniqueId: string | null;
  discovered: string[];
}

interface Slot {
  installed: InstalledIntegration;
  enabled: boolean;
  code: Promise<Integration> | undefined;
  error: string | null;
}

interface Entry {
  readonly record: EntryRecord;
  status: EntryStatus;
  error: string | null;
  errorCode: string | null;
  /** Present from the start of the setup to the end of the teardown. */
  session: Session | undefined;
}

/** What one setup of an entry holds. */
interface Session {
  readonly controller: AbortController;
  readonly devices: Set<Device>;
  /** Turned off first when tearing down: nothing the integration says counts any more. */
  isLive: boolean;
  teardown: Teardown | undefined;
  readonly transports: TransportScope;
  readonly audio: AudioScope;
}

export interface ManagerOptions {
  /** Kept up to date with what the store installs, updates and removes. */
  installed: Map<string, InstalledIntegration>;
  storage: Storage;
  devices: DeviceRegistry;
  transports: TransportHub;
  audio: Audio;
  log: FastifyBaseLogger;
  setupTimeoutMs?: number | undefined;
}

/** Integrations, whether enabled or not, and their entries. */
export class IntegrationManager {
  readonly #installed: Map<string, InstalledIntegration>;
  readonly #storage: Storage;
  readonly #devices: DeviceRegistry;
  readonly #transports: TransportHub;
  readonly #audio: Audio;
  readonly #log: FastifyBaseLogger;
  readonly #setupTimeoutMs: number;
  readonly #slots = new Map<string, Slot>();
  readonly #entries = new Map<string, Entry>();
  /** Changes to one integration happen one after the other. */
  readonly #turns = new Map<string, Promise<unknown>>();
  readonly #listeners = new Set<() => void>();
  readonly #codeListeners = new Set<(id: string) => void>();
  #isShuttingDown = false;

  constructor({ installed, storage, devices, transports, audio, log, setupTimeoutMs }: ManagerOptions) {
    this.#installed = installed;
    this.#storage = storage;
    this.#devices = devices;
    this.#transports = transports;
    this.#audio = audio;
    this.#log = log;
    this.#setupTimeoutMs = setupTimeoutMs ?? SETUP_TIMEOUT_MS;
    const enabled = new Set(storage.integrations.listEnabled());
    for (const [id, integration] of installed) {
      this.#slots.set(id, { installed: integration, enabled: enabled.has(id), code: undefined, error: null });
    }
    for (const record of storage.entries.list()) {
      const isEnabled = this.#slots.get(record.integrationId)?.enabled ?? false;
      this.#entries.set(record.id, { record, status: isEnabled ? 'setting_up' : 'disabled', error: null, errorCode: null, session: undefined });
      if (isEnabled) devices.loadEntry(record.id);
    }
  }

  /** Sets up the entries of enabled integrations. The server does not wait for it to be ready. */
  start(): void {
    for (const [id, slot] of this.#slots) {
      if (slot.enabled) void this.#inTurn(id, () => this.#setUpAll(id));
    }
  }

  /** Resolves once everything asked so far is done. */
  async settled(): Promise<void> {
    await Promise.all(this.#turns.values());
  }

  /** Called when an integration is enabled or disabled, and when an entry is added or removed. */
  onChange(listener: () => void): void {
    this.#listeners.add(listener);
  }

  /** Called when an integration comes, goes, or changes version. What belongs to its former code must end at once. */
  onCodeChange(listener: (id: string) => void): void {
    this.#codeListeners.add(listener);
  }

  has(id: string): boolean {
    return this.#slots.has(id);
  }

  countEntries(id: string): number {
    return this.#entriesOf(id).length;
  }

  list(): IntegrationView[] {
    return [...this.#slots.keys()].map((id) => this.get(id));
  }

  get(id: string): IntegrationView {
    const { installed, enabled, error } = this.#requireSlot(id);
    return { manifest: installed.manifest, enabled, error, entries: this.#entriesOf(id).length };
  }

  async setEnabled(id: string, enabled: boolean): Promise<IntegrationView> {
    this.#requireSlot(id);
    await this.#inTurn(id, async () => {
      const slot = this.#requireSlot(id);
      if (slot.enabled === enabled) return;
      if (enabled) await this.#enable(id, slot);
      else await this.#disable(id, slot);
      this.#publish();
    });
    return this.get(id);
  }

  async #enable(id: string, slot: Slot): Promise<void> {
    this.#storage.integrations.setEnabled(id, true);
    slot.enabled = true;
    this.#log.info({ integration: id, enabled: true }, 'integration changed');
    // Loaded at once, so that whoever enables it learns whether it works.
    await this.#load(id).catch(() => {});
    for (const { record } of this.#entriesOf(id)) this.#devices.loadEntry(record.id);
    await this.#setUpAll(id);
  }

  async #disable(id: string, slot: Slot): Promise<void> {
    this.#storage.integrations.setEnabled(id, false);
    slot.enabled = false;
    this.#log.info({ integration: id, enabled: false }, 'integration changed');
    slot.error = null;
    await Promise.all(
      this.#entriesOf(id).map(async (entry) => {
        await this.#tearDown(entry);
        entry.status = 'disabled';
        entry.error = null;
        entry.errorCode = null;
        this.#devices.unloadEntry(entry.record.id);
      }),
    );
  }

  // --- What the store changes

  /**
   * Makes an integration known, disabled whatever was stored of another one with this id. With `keepsEnabled`, it was
   * already the one people chose, whose files could not be used until now.
   */
  async install(id: string, installed: InstalledIntegration, { keepsEnabled = false } = {}): Promise<void> {
    await this.#inTurn(id, async () => {
      if (this.#slots.has(id)) throw new Error(`"${id}" is already installed`);
      const wasEnabled = this.#storage.integrations.listEnabled().includes(id);
      const slot: Slot = { installed, enabled: false, code: undefined, error: null };
      this.#installed.set(id, installed);
      this.#slots.set(id, slot);
      for (const entry of this.#entriesOf(id)) entry.status = 'disabled';
      this.#publishCode(id);
      if (keepsEnabled && wasEnabled) await this.#enable(id, slot);
      else this.#storage.integrations.setEnabled(id, false);
      this.#publish();
    });
  }

  /** Forgets the code of an integration. Its entries and devices stay, as those of a disabled one. */
  async uninstall(id: string): Promise<void> {
    await this.#inTurn(id, async () => {
      const slot = this.#requireSlot(id);
      await this.#disable(id, slot);
      // While it is still known: whoever follows it learns that it is disabled.
      this.#publish();
      this.#installed.delete(id);
      this.#slots.delete(id);
      this.#publishCode(id);
      this.#publish();
    });
  }

  /** Removes every entry of an integration, with their devices. */
  async removeEntriesOf(id: string): Promise<void> {
    await this.#inTurn(id, async () => {
      for (const entry of this.#entriesOf(id)) await this.#remove(entry);
    });
  }

  /** The stored data of its entries, by entry. */
  readEntryData(id: string): Record<string, JsonObject> {
    return Object.fromEntries(this.#entriesOf(id).map(({ record }) => [record.id, structuredClone(record.data)]));
  }

  /**
   * Goes from one version of an integration to another without a restart. When it is enabled, the new code is imported
   * and shown the stored entries before anything stops; then devices are made safe, and entries set up again. If the new
   * version cannot be loaded, refuses an entry the present one accepts, or fails to set it up, the present version is
   * back and this throws the reason. `formerData` is what an entry had with an earlier version, used where the present data is refused.
   */
  async replace(id: string, next: InstalledIntegration, formerData: Record<string, JsonObject> = {}): Promise<void> {
    await this.#inTurn(id, async () => {
      const slot = this.#requireSlot(id);
      const previous = { installed: slot.installed, code: slot.code };
      if (!slot.enabled) {
        this.#exchange(id, slot, { installed: next, code: undefined });
        this.#publish();
        return;
      }
      const code = await this.#import(next);
      const entries = this.#entriesOf(id).map((entry) => ({
        entry,
        wasFailing: entry.status === 'failed',
        dataBefore: structuredClone(entry.record.data),
        devicesBefore: new Set(this.#devices.listForEntry(entry.record.id)),
        data: chooseData(code, entry.record.data, formerData[entry.record.id]),
      }));
      const refused = entries.find(({ data, wasFailing }) => !data.isAccepted && !wasFailing);
      if (refused) throw new Error(refused.data.reason);

      const restart = async (): Promise<void> => {
        await this.#setUpAll(id);
        // The address of their cards has the version in it.
        for (const { entry } of entries) for (const device of this.#devices.listForEntry(entry.record.id)) device.renewRevision();
        this.#publish();
      };
      const tearDownAll = () => Promise.all(entries.map(({ entry }) => this.#tearDown(entry)));

      await tearDownAll();
      for (const { entry, data } of entries) if (data.isFormer) this.#saveData(entry.record, data.value);
      this.#exchange(id, slot, { installed: next, code: Promise.resolve(code) });
      await restart();
      // An entry whose device cannot be reached is no reason to go back.
      const failed = entries.find(({ entry, wasFailing }) => entry.status === 'failed' && entry.errorCode === null && !wasFailing);
      if (!failed || this.#isShuttingDown) return;

      const reason = failed.entry.error ?? 'An entry could not be set up';
      this.#log.warn({ integration: id, version: next.manifest.version, reason }, 'back to the previous version');
      await tearDownAll();
      for (const { entry, dataBefore, devicesBefore } of entries) {
        this.#saveData(entry.record, dataBefore);
        for (const device of this.#devices.listForEntry(entry.record.id)) {
          if (!devicesBefore.has(device)) this.#devices.remove(device);
        }
      }
      this.#exchange(id, slot, previous);
      await restart();
      throw new Error(reason);
    });
  }

  #exchange(id: string, slot: Slot, { installed, code }: Pick<Slot, 'installed' | 'code'>): void {
    slot.installed = installed;
    slot.code = code;
    slot.error = null;
    this.#installed.set(id, installed);
    this.#publishCode(id);
  }

  #saveData(record: EntryRecord, data: JsonObject): void {
    record.data = structuredClone(data);
    this.#storage.entries.updateData(record.id, record.data);
  }

  /** The code of an enabled integration, imported the first time. */
  async codeOf(id: string): Promise<Integration> {
    if (!this.#requireSlot(id).enabled) {
      throw new ApiError(409, 'integration_disabled', 'Enable this integration first');
    }
    try {
      return await this.#load(id);
    } catch {
      throw new ApiError(502, 'integration_failed', 'This integration could not be loaded');
    }
  }

  /** Every device concerned by a change to an integration or an entry, even while it is hidden. */
  deviceIdsOf({ integration, entry }: { integration?: string; entry?: string }): string[] {
    return [...this.#entries.values()]
      .filter(({ record }) => record.id === entry || record.integrationId === integration)
      .flatMap(({ record }) => this.#storage.devices.listForEntry(record.id).map(({ id }) => id));
  }

  // --- Entries

  listEntries(): EntryView[] {
    return [...this.#entries.values()].map((entry) => this.#view(entry));
  }

  /** Whether an entry covers this discovered item, even if its integration is disabled. */
  covers(itemId: string): boolean {
    return [...this.#entries.values()].some(({ record }) => record.discovered.includes(itemId));
  }

  async addEntry(integrationId: string, input: NewEntry): Promise<EntryView> {
    return this.#inTurn(integrationId, async () => {
      const code = await this.codeOf(integrationId);
      const isKnown = ({ record }: Entry) => input.uniqueId !== null && record.uniqueId === input.uniqueId;
      if (this.#entriesOf(integrationId).some(isKnown)) {
        throw new ApiError(409, 'already_configured', 'This is already configured');
      }
      const record: EntryRecord = { id: randomUUID(), integrationId, createdAt: Date.now(), ...input };
      // Data the integration would refuse at the next start must not be stored.
      code.parseEntry(structuredClone(record.data));
      this.#storage.entries.insert(record);
      const entry: Entry = { record, status: 'setting_up', error: null, errorCode: null, session: undefined };
      this.#entries.set(record.id, entry);
      await this.#setUp(entry);
      this.#publish();
      return this.#view(entry);
    });
  }

  async reloadEntry(id: string): Promise<EntryView> {
    const { record } = this.#requireEntry(id);
    return this.#inTurn(record.integrationId, async () => {
      const entry = this.#requireEntry(id);
      // Refuses a disabled integration.
      await this.codeOf(record.integrationId);
      await this.#tearDown(entry);
      await this.#setUp(entry);
      return this.#view(entry);
    });
  }

  async removeEntry(id: string): Promise<void> {
    const { record } = this.#requireEntry(id);
    await this.#inTurn(record.integrationId, () => this.#remove(this.#requireEntry(id)));
  }

  /** Removes a device, and its entry when it was the only one. */
  async removeDevice(id: string): Promise<void> {
    await this.#inTurn(this.#devices.get(id).integrationId, async () => {
      const device = this.#devices.get(id);
      if (this.#devices.listForEntry(device.entryId).length === 1) {
        await this.#remove(this.#requireEntry(device.entryId));
      } else if (device.isAttached) {
        // It would come back at the next start.
        throw new ApiError(409, 'device_in_use', 'Its entry still provides this device: remove the entry');
      } else {
        this.#devices.remove(device);
      }
    });
  }

  /** Devices must already be safe. */
  async shutDown(): Promise<void> {
    this.#isShuttingDown = true;
    await Promise.all([...this.#entries.values()].map((entry) => this.#tearDown(entry, { areDevicesSafe: true })));
  }

  // ---

  async #setUpAll(integrationId: string): Promise<void> {
    await Promise.all(this.#entriesOf(integrationId).map((entry) => this.#setUp(entry)));
  }

  async #setUp(entry: Entry): Promise<void> {
    if (this.#isShuttingDown) return;
    const { record } = entry;
    const { manifest } = this.#requireSlot(record.integrationId).installed;
    const controller = new AbortController();
    const session: Session = {
      controller,
      devices: new Set(),
      isLive: true,
      teardown: undefined,
      transports: this.#transports.createScope(record.title, manifest, controller.signal),
      audio: this.#audio.createScope(record),
    };
    entry.session = session;
    entry.status = 'setting_up';
    entry.error = null;
    entry.errorCode = null;
    try {
      const code = await this.#load(record.integrationId);
      const data = code.parseEntry(structuredClone(record.data));
      session.teardown = await this.#runSetup(code, this.#createContext(entry, session, data), session);
      entry.status = 'ready';
    } catch (error) {
      this.#log.error({ err: error, integration: record.integrationId, entry: record.id }, 'entry not set up');
      await this.#tearDown(entry);
      entry.status = 'failed';
      entry.error = messageOf(error);
      entry.errorCode = error instanceof TransportError ? error.code : null;
    }
  }

  async #runSetup(code: Integration, context: EntryContext<unknown>, session: Session): Promise<Teardown | undefined> {
    const setup = (async () => (await code.setup(context)) ?? undefined)();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The integration took too long to start')), this.#setupTimeoutMs);
    });
    try {
      return await Promise.race([setup, timeout]);
    } finally {
      clearTimeout(timer);
      // Finished after it was given up: what it opened must still be closed.
      setup.then((teardown) => session.isLive || teardown?.()).catch(() => {});
    }
  }

  async #tearDown(entry: Entry, { areDevicesSafe = false } = {}): Promise<void> {
    const { session, record } = entry;
    if (!session) return;
    session.isLive = false;
    if (!areDevicesSafe) {
      await Promise.all([...session.devices].map((device) => device.retire()));
    }
    // While what plays them still works.
    await session.audio.close();
    session.controller.abort();
    try {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        (async () => session.teardown?.())(),
        new Promise((resolve) => (timer = setTimeout(resolve, TEARDOWN_TIMEOUT_MS))),
      ]).finally(() => clearTimeout(timer));
    } catch (error) {
      this.#log.warn({ err: error, entry: record.id }, 'integration did not close properly');
    }
    // Before anything is set up again: it may want the same port.
    await session.transports.release();
    for (const device of session.devices) device.detach();
    entry.session = undefined;
  }

  async #remove(entry: Entry): Promise<void> {
    await this.#tearDown(entry);
    const { id } = entry.record;
    // First: whoever learns that its devices are gone reads what accounts are restricted to again.
    this.#storage.entries.delete(id);
    this.#devices.unloadEntry(id);
    this.#entries.delete(id);
    this.#publish();
  }

  #createContext(entry: Entry, session: Session, data: unknown): EntryContext<unknown> {
    const { record } = entry;
    return {
      id: record.id,
      title: record.title,
      data,
      log: this.#log.child({ integration: record.integrationId, entry: record.id }),
      signal: session.controller.signal,
      get serial() {
        return session.transports.serial;
      },
      get bluetooth() {
        return session.transports.bluetooth;
      },
      audio: session.audio.audio,
      addDevice: (descriptor, driver) => {
        if (!session.isLive) throw new Error('This entry is no longer active');
        const device = this.#devices.declare(record, descriptor, driver);
        session.devices.add(device);
        return this.#createHandle(session, device, driver);
      },
      saveData: (newData) => {
        if (session.isLive) this.#saveData(record, newData);
      },
    };
  }

  #createHandle(session: Session, device: Device, driver: DeviceDriver): DeviceHandle {
    return {
      id: device.id,
      setAvailable: (values = {}) => {
        if (session.isLive && device.setAvailable(values)) this.#devices.markReachable(device);
      },
      setUnavailable: () => {
        if (session.isLive) device.setUnavailable();
      },
      report: (values) => {
        if (session.isLive) device.report(values);
      },
      override: (capabilities) => {
        if (session.isLive) device.override(capabilities);
      },
      describe: (descriptor: DeviceDescriptor) => {
        if (session.isLive) this.#devices.redescribe(device, descriptor, driver);
      },
      setInfo: (info) => {
        if (session.isLive) this.#devices.setInfo(device, info);
      },
    };
  }

  #load(id: string): Promise<Integration> {
    const slot = this.#requireSlot(id);
    slot.code ??= this.#import(slot.installed).then(
      (code) => {
        slot.error = null;
        return code;
      },
      (error: unknown) => {
        // Tried again next time.
        slot.code = undefined;
        slot.error = messageOf(error);
        this.#log.error({ err: error, integration: id }, 'integration not loaded');
        throw error;
      },
    );
    return slot.code;
  }

  /** A module may wait for something that never comes. */
  async #import(installed: InstalledIntegration): Promise<Integration> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Its code took too long to load')), this.#setupTimeoutMs);
    });
    return Promise.race([loadIntegration(installed), timeout]).finally(() => clearTimeout(timer));
  }

  #view(entry: Entry): EntryView {
    const { record, status, error, errorCode } = entry;
    const isInstalled = this.#slots.has(record.integrationId);
    return {
      record,
      status: isInstalled ? status : 'failed',
      error: isInstalled ? error : 'This integration is not installed',
      errorCode: isInstalled ? errorCode : null,
      deviceIds: this.#devices.listForEntry(record.id).map((device) => device.id),
    };
  }

  #entriesOf(integrationId: string): Entry[] {
    return [...this.#entries.values()].filter(({ record }) => record.integrationId === integrationId);
  }

  #requireSlot(id: string): Slot {
    const slot = this.#slots.get(id);
    if (!slot) throw new ApiError(404, 'unknown_integration', 'No such integration');
    return slot;
  }

  #requireEntry(id: string): Entry {
    const entry = this.#entries.get(id);
    if (!entry) throw new ApiError(404, 'unknown_entry', 'No such entry');
    return entry;
  }

  #inTurn<T>(integrationId: string, work: () => Promise<T>): Promise<T> {
    const turn = (this.#turns.get(integrationId) ?? Promise.resolve()).then(work);
    this.#turns.set(
      integrationId,
      turn.catch(() => {}),
    );
    return turn;
  }

  #publish(): void {
    for (const listener of this.#listeners) listener();
  }

  #publishCode(id: string): void {
    for (const listener of this.#codeListeners) listener(id);
  }
}

interface ChosenData {
  value: JsonObject;
  isAccepted: boolean;
  /** Taken from an earlier version. */
  isFormer: boolean;
  /** Why the present data is refused. */
  reason: string;
}

/** The present data of an entry if this code accepts it, otherwise what it had with an earlier version. */
function chooseData(code: Integration, present: JsonObject, former: JsonObject | undefined): ChosenData {
  let reason = '';
  for (const value of former ? [present, former] : [present]) {
    try {
      code.parseEntry(structuredClone(value));
      return { value, isAccepted: true, isFormer: value !== present, reason };
    } catch (error) {
      reason ||= messageOf(error);
    }
  }
  return { value: present, isAccepted: false, isFormer: false, reason };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
