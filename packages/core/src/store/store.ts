import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { IntegrationManifest } from '@nexumplus/sdk';
import { ARCHIVE_LIMITS } from '@nexumplus/sdk/pack';
import type { FastifyBaseLogger } from 'fastify';
import type { Auth } from '../access/accounts.ts';
import { requireConfigurable } from '../access/command-rights.ts';
import { ApiError } from '../api/errors.ts';
import type { IntegrationManager } from '../integrations/manager.ts';
import type { StateStore, TopicWriter } from '../state/state-store.ts';
import type { TopicState } from '../state/topic-state.ts';
import type { CommunityRecord, InstalledVersion, Storage } from '../storage/storage.ts';
import type { GitHub, Release } from './github.ts';
import { Listing, type IndexState } from './listing.ts';
import { isSameRepository, parseAddress, parseCoordinates, toIssuesUrl, toText, type Repository } from './repository.ts';
import { toPlainLines } from './texts.ts';
import { UpdateChecks, type CheckTimers } from './update-checks.ts';
import { unpack } from './unpack.ts';
import { compareVersions } from './versions.ts';
import { readCommunityManifest, type Breakage, type VersionsFolder } from './versions-folder.ts';

export const STORE_TOPIC = 'store';
const PREVIEW_LIFETIME_MS = 15 * 60_000;
const MAX_PREVIEWS = 5;
const LISTING_MAX_AGE_MS = 3_600_000;
const NOTES_MAX_LENGTH = 8_000;
const PROGRESS_STEP_BYTES = 64 * 1024;

export const OPERATIONS = ['installing', 'updating', 'going_back', 'removing'] as const;
export type Operation = (typeof OPERATIONS)[number];

export interface StoreItem {
  id: string;
  name: string;
  description: string | null;
  source: 'official' | 'listed' | 'address';
  repository: string | null;
  /** Where to report a bug. */
  issuesUrl: string | null;
  /** Null when it is not installed. */
  version: string | null;
  installedAt: number | null;
  sha256: string | null;
  enabled: boolean;
  /** Why its code could not be loaded. */
  error: string | null;
  entries: number;
  availableVersion: string | null;
  availableSince: number | null;
  updateAvailable: boolean;
  /** Why its repository could not be asked. */
  checkError: string | null;
  previousVersion: string | null;
  broken: Breakage | null;
  operation: Operation | null;
  /** The last change that was given up, until another succeeds. */
  failure: { version: string; message: string } | null;
}

export interface StoreView {
  index: { source: string; state: IndexState; readAt: number | null; ignored: number };
  checks: { automatic: boolean; running: boolean; checkedAt: number | null; rateLimitedUntil: number | null };
  updates: number;
  integrations: StoreItem[];
}

export interface PreviewView {
  id: string;
  sha256: string;
  size: number;
  expiresAt: number;
  action: 'install' | 'update' | 'repair';
  manifest: IntegrationManifest;
  repository: string;
  listed: boolean;
  listedRepository: string | null;
  checkedAgainst: ('index' | 'github')[];
  release: { tag: string; publishedAt: number | null; notes: string };
  installedVersion: string | null;
  enabled: boolean;
  entries: number;
  formerRepository: string | null;
}

interface Preview {
  readonly view: PreviewView;
  readonly userId: string;
  readonly folder: string;
  readonly expiry: NodeJS.Timeout;
}

export interface StoreOptions {
  folder: VersionsFolder;
  /** Without it, nothing outside is ever asked. */
  github: GitHub | undefined;
  /** `owner/name/branch/file.json` */
  indexSource: string;
  /** Of the server, and so of the integrations that come with it. */
  projectRepository: Repository;
  /** Ids of the integrations that come with the server. */
  shipped: ReadonlySet<string>;
  /** What could not be used at start. */
  broken: ReadonlyMap<string, Breakage>;
  integrations: IntegrationManager;
  storage: Storage;
  state: StateStore;
  log: FastifyBaseLogger;
  timers?: Partial<CheckTimers> | undefined;
  previewLifetimeMs?: number | undefined;
}

/**
 * Installs, updates and removes community integrations. Their code runs in the server with all its rights, which nothing
 * here can change: what it guarantees is that the archive that was shown and confirmed is the one that is installed, and
 * that reading what others publish harms nothing by itself.
 */
export class Store {
  readonly #options: StoreOptions;
  readonly #listing: Listing;
  readonly #checks: UpdateChecks;
  readonly #writer: TopicWriter;
  readonly #broken: Map<string, Breakage>;
  readonly #operations = new Map<string, Operation>();
  readonly #failures = new Map<string, { version: string; message: string }>();
  readonly #previews = new Map<string, Preview>();
  #download: { repository: string | null; received: number; total: number | null } | undefined;
  /** Everything under way. */
  readonly #work = new Set<Promise<unknown>>();
  #isClosed = false;

  constructor(options: StoreOptions) {
    this.#options = options;
    const { github, storage, state, log, timers } = options;
    this.#broken = new Map(options.broken);
    this.#listing = new Listing(github, storage.settings, options.indexSource);
    this.#checks = new UpdateChecks({
      github,
      settings: storage.settings,
      listing: this.#listing,
      listInstalled: () => this.#listRecords().filter(({ id, current }) => current !== null && !options.shipped.has(id)),
      onChange: () => this.#publish(),
      onError: (error) => log.error({ err: error }, 'store check failed'),
      timers,
    });
    this.#writer = state.define({ name: STORE_TOPIC, permission: 'integrations.manage' });
    // Enabled, disabled, or an entry more or less.
    options.integrations.onChange(() => this.#publish());
    this.#publish();
  }

  start(): void {
    this.#checks.start();
  }

  /** Whether an integration is being downloaded, installed or removed. */
  get isBusy(): boolean {
    return this.#download !== undefined || this.#operations.size > 0;
  }

  /** Gives up what is being asked or downloaded, at once. Wait with `settled` before closing the storage. */
  close(): void {
    this.#isClosed = true;
    this.#checks.stop();
    this.#options.github?.close();
    for (const { expiry } of this.#previews.values()) clearTimeout(expiry);
  }

  /** Reading it asks for news in the background when what is known is old. The topic then follows. */
  read(): StoreView {
    this.#checks.runIfStale();
    return this.#view();
  }

  check(): StoreView {
    this.#checks.run();
    return this.#view();
  }

  setAutomatic(isAutomatic: boolean): StoreView {
    this.#checks.setAutomatic(isAutomatic);
    return this.#view();
  }

  /** Resolves when nothing is being checked, downloaded or changed. */
  async settled(): Promise<void> {
    await Promise.allSettled([this.#checks.settled(), ...this.#work]);
  }

  // --- Previews

  /**
   * Downloads the latest release of an integration to a temporary place, reads its manifest without running anything, and
   * tells what would be installed.
   */
  preview(auth: Auth, wanted: { id: string } | { repository: string }): Promise<PreviewView> {
    return this.#track(this.#preview(auth, wanted));
  }

  async #preview(auth: Auth, wanted: { id: string } | { repository: string }): Promise<PreviewView> {
    const { github, folder, log } = this.#options;
    // What is asked wrongly is said before anything is asked outside.
    const typed = 'id' in wanted ? undefined : toText(parseAddress(wanted.repository));
    if ('id' in wanted && this.#options.shipped.has(wanted.id)) throw officialIntegration();
    if (!github || this.#isClosed) throw new ApiError(502, 'github_unreachable', 'This server does not reach GitHub');
    if (this.#download) throw new ApiError(409, 'store_busy', 'Another integration is being downloaded');
    this.#download = { repository: typed ?? null, received: 0, total: null };
    this.#publish();

    const id = randomUUID();
    let temporary: string | undefined;
    let repository = typed;
    try {
      // The list says where an integration comes from, and which archive it must be.
      await this.#listing.refreshIfOlderThan(LISTING_MAX_AGE_MS);
      repository ??= this.#repositoryOf((wanted as { id: string }).id);
      this.#download = { repository, received: 0, total: null };
      const coordinates = parseCoordinates(repository)!;
      const { value, etag } = await github.readLatestRelease(coordinates);
      const release = value!;
      // Before anything is downloaded for nothing.
      const { action, record, listed } = this.#requireInstallable(release, repository, 'id' in wanted ? wanted.id : undefined);
      if (record?.current) this.#checks.note(release.id, repository, release, etag);
      if (release.size > ARCHIVE_LIMITS.archiveBytes) throw new ApiError(422, 'too_large', 'The archive is too large');
      this.#download.total = release.size;
      this.#publish();

      temporary = await folder.createTemporary(id);
      const archive = join(temporary, 'archive.tar.gz');
      let shown = 0;
      const sha256 = await github.download(coordinates, release, archive, (received) => {
        if (received - shown < PROGRESS_STEP_BYTES && received < release.size) return;
        shown = received;
        this.#download = { ...this.#download!, received };
        this.#publishDownload();
      });
      const checkedAgainst = checkDigests(sha256, release, listed?.digests.get(release.version));

      const unpacked = join(temporary, 'content');
      await folder.createTemporary(join(id, 'content'));
      await unpack(archive, unpacked);
      await folder.delete(archive);
      const manifest = readCommunityManifest(unpacked);
      if (manifest.id !== release.id) throw new ApiError(422, 'id_mismatch', 'The manifest has another id than the archive');
      if (manifest.version !== release.version) {
        throw new ApiError(422, 'version_mismatch', 'The manifest has another version than the release');
      }

      const inIndex = this.#listing.find(manifest.id);
      const entries = this.#options.integrations.countEntries(manifest.id);
      const { tag, publishedAt, notes, size } = release;
      const lifetimeMs = this.#options.previewLifetimeMs ?? PREVIEW_LIFETIME_MS;
      const view: PreviewView = {
        id,
        sha256,
        size,
        expiresAt: Date.now() + lifetimeMs,
        action,
        manifest,
        repository,
        listed: listed !== undefined,
        listedRepository: inIndex && !listed ? inIndex.repository : null,
        checkedAgainst,
        release: { tag, publishedAt, notes: toPlainLines(notes, NOTES_MAX_LENGTH) },
        installedVersion: record?.current?.version ?? null,
        enabled: record?.current ? this.#isEnabled(manifest.id) : false,
        entries,
        formerRepository: record && entries > 0 && !isSameRepository(record.repository, repository) ? record.repository : null,
      };
      if (this.#isClosed) throw new ApiError(503, 'server_stopping', 'The server is stopping');
      const expiry = setTimeout(() => void this.#dropPreview(id), lifetimeMs).unref();
      this.#previews.set(id, { view, userId: auth.user.id, folder: temporary, expiry });
      const [oldest] = this.#previews.keys();
      if (this.#previews.size > MAX_PREVIEWS) void this.#dropPreview(oldest!);
      return view;
    } catch (error) {
      if (temporary) await folder.discard(temporary);
      const { code } = error as ApiError;
      log.info({ repository, code, user: auth.user.id }, 'integration not previewed');
      throw error;
    } finally {
      this.#download = undefined;
      this.#publish();
    }
  }

  async cancelPreview(auth: Auth, id: string): Promise<void> {
    this.#requirePreview(auth, id);
    await this.#dropPreview(id);
  }

  /** Installs what a preview showed, and only that: `sha256` names it. */
  async confirm(auth: Auth, previewId: string, sha256: string): Promise<StoreItem> {
    const { view, folder: temporary } = this.#requirePreview(auth, previewId);
    if (view.sha256 !== sha256) {
      throw new ApiError(409, 'preview_mismatch', 'This is not the SHA-256 of what was shown');
    }
    const { manifest, repository, action } = view;
    const { id, name, version } = manifest;
    this.#requireMayChange(auth, id);
    const record = this.#options.storage.community.get(id);
    const isSame =
      (record?.current?.version ?? null) === view.installedVersion && this.#actionFor(id, record, version) === action &&
      (!record?.current || isSameRepository(record.repository, repository));
    if (!isSame) throw new ApiError(409, 'store_changed', 'What is installed has changed since: look at it again');

    return this.#operate(id, action === 'install' ? 'installing' : 'updating', async () => {
      // Used once, whatever comes of it. Its folder is deleted at the end.
      clearTimeout(this.#previews.get(previewId)?.expiry);
      this.#previews.delete(previewId);
      try {
        const next: InstalledVersion = { version, sha256, installedAt: Date.now() };
        await this.#install({ id, name, repository, next, unpacked: join(temporary, 'content'), before: record });
      } finally {
        await this.#options.folder.discard(temporary);
      }
      this.#options.log.info({ integration: id, version, sha256, repository, user: auth.user.id }, 'integration installed');
    });
  }

  // --- What is installed

  /** Returns to the version that was there before, which becomes the previous one in turn. */
  async goBack(auth: Auth, id: string, version: string): Promise<StoreItem> {
    const { folder, storage, log } = this.#options;
    const record = this.#requireInstalled(id);
    if (this.#options.shipped.has(id)) throw officialIntegration();
    this.#requireMayChange(auth, id);
    const { current, previous } = record;
    if (previous?.version !== version) {
      throw new ApiError(409, 'no_previous_version', 'This version is not the one that was kept');
    }
    return this.#operate(id, 'going_back', async () => {
      // Checked again: its files have been there for a while.
      const installed = folder.read(id, previous);
      const entryData = this.#options.integrations.readEntryData(id);
      await this.#switch(id, installed, previous, 'go_back_failed');
      const { version, sha256, installedAt } = previous;
      // A version that cannot be used is not kept.
      const wasBroken = this.#broken.delete(id);
      storage.community.save({
        ...record,
        name: installed.manifest.name,
        current: { version, sha256, installedAt },
        previous: wasBroken ? null : { ...current!, entryData },
      });
      if (wasBroken) await folder.discard(folder.pathOf(id, current!));
      log.info({ integration: id, version, user: auth.user.id }, 'back to the previous version of an integration');
    });
  }

  /** Deletes the code. Without `forgetsEntries`, installing it again brings everything back. */
  async remove(auth: Auth, id: string, { forgetsEntries }: { forgetsEntries: boolean }): Promise<StoreView> {
    const { folder, storage, integrations, log } = this.#options;
    const record = this.#requireInstalled(id);
    this.#requireMayChange(auth, id);
    await this.#operate(id, 'removing', async () => {
      // Of an id the server now has itself, only the unused files go: the entries are those of its own integration.
      const isOurs = !this.#options.shipped.has(id);
      if (isOurs) {
        if (integrations.has(id)) await integrations.uninstall(id);
        else storage.integrations.setEnabled(id, false);
        if (forgetsEntries) await integrations.removeEntriesOf(id);
      }
      if (isOurs && integrations.countEntries(id) > 0) storage.community.save({ ...record, current: null, previous: null });
      else storage.community.delete(id);
      this.#broken.delete(id);
      this.#checks.forget(id);
      await folder.discard(join(folder.path, id));
      log.info({ integration: id, forgetsEntries, user: auth.user.id }, 'integration removed');
    });
    return this.#view();
  }

  async #install(change: {
    id: string;
    name: string;
    repository: string;
    next: InstalledVersion;
    unpacked: string;
    before: CommunityRecord | undefined;
  }): Promise<void> {
    const { id, name, repository, next, unpacked, before } = change;
    const { folder, storage, integrations } = this.#options;
    const { current = null, previous = null } = before ?? {};
    const pathOf = (version: InstalledVersion | null) => (version ? folder.pathOf(id, version) : undefined);
    const target = folder.pathOf(id, next);

    await folder.place(unpacked, id, next);
    const entryData = integrations.readEntryData(id);
    try {
      await this.#switch(id, folder.read(id, next), next, 'update_failed');
    } catch (error) {
      if (target !== pathOf(current) && target !== pathOf(previous)) await folder.discard(target);
      throw error;
    }
    // What could not be used is not worth coming back to. What came before it still is.
    const isRepaired = this.#broken.delete(id);
    const kept = isRepaired ? previous : current && { ...current, entryData };
    const isKeptElsewhere = kept !== null && pathOf(kept) !== target;
    storage.community.save({ id, name, repository, current: next, previous: isKeptElsewhere ? kept : null });
    for (const path of [pathOf(current), pathOf(previous)]) {
      if (path && path !== target && !(isKeptElsewhere && path === pathOf(kept))) await folder.discard(path);
    }
  }

  /** Puts a version in service, whether or not another one is. */
  async #switch(
    id: string,
    installed: ReturnType<VersionsFolder['read']>,
    { version, entryData }: InstalledVersion,
    code: 'update_failed' | 'go_back_failed',
  ): Promise<void> {
    const { integrations, log } = this.#options;
    if (!integrations.has(id)) {
      await integrations.install(id, installed, { keepsEnabled: this.#broken.has(id) });
    } else {
      try {
        await integrations.replace(id, installed, entryData);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log.warn({ err: error, integration: id, version }, 'integration not changed: its present version stays');
        this.#failures.set(id, { version, message });
        throw new ApiError(502, code, `The present version stays, because this one does not work: ${message}`);
      }
    }
    this.#failures.delete(id);
  }

  /** One change at a time for each integration. */
  #operate(id: string, operation: Operation, work: () => Promise<void>): Promise<StoreItem> {
    return this.#track(this.#runOperation(id, operation, work));
  }

  async #runOperation(id: string, operation: Operation, work: () => Promise<void>): Promise<StoreItem> {
    this.#requireIdle(id);
    if (this.#isClosed) throw new ApiError(503, 'server_stopping', 'The server is stopping');
    this.#operations.set(id, operation);
    this.#publish();
    try {
      await work();
    } finally {
      this.#operations.delete(id);
      this.#publish();
    }
    return this.#listItems().find((item) => item.id === id)!;
  }

  async #track<T>(work: Promise<T>): Promise<T> {
    this.#work.add(work);
    try {
      return await work;
    } finally {
      this.#work.delete(work);
    }
  }

  // --- Checks

  /**
   * Whether this release can be installed, judged by its name alone. The same things are checked again on the manifest,
   * since both come from its author.
   */
  #requireInstallable(release: Release, repository: string, wantedId: string | undefined) {
    const { id, version } = release;
    const listed = this.#listing.findByRepository(repository);
    const expected = wantedId ?? listed?.id ?? id;
    if (id !== expected) throw new ApiError(422, 'id_mismatch', `The archive is that of "${id}", not of "${expected}"`);
    if (this.#options.shipped.has(id)) {
      throw new ApiError(422, 'reserved_id', 'This id is that of an integration that comes with the server');
    }
    const record = this.#options.storage.community.get(id);
    if (record?.current && !isSameRepository(record.repository, repository)) {
      throw new ApiError(409, 'other_repository', `"${id}" is already installed from ${record.repository}`);
    }
    this.#requireIdle(id);
    return { action: this.#actionFor(id, record, version), record, listed };
  }

  #actionFor(id: string, record: CommunityRecord | undefined, version: string): PreviewView['action'] {
    if (!record?.current) return 'install';
    const difference = compareVersions(version, record.current.version);
    if (difference < 0) throw new ApiError(409, 'older_version', 'The version installed is a later one');
    if (this.#broken.has(id)) return 'repair';
    if (difference === 0) throw new ApiError(409, 'already_installed', 'This version is already installed');
    return 'update';
  }

  #requireIdle(id: string): void {
    if (this.#operations.has(id)) {
      throw new ApiError(409, 'operation_in_progress', 'This integration is already being changed');
    }
  }

  /** Its devices stop, as when it is disabled: not for someone who may not touch them. */
  #requireMayChange(auth: Auth, id: string): void {
    requireConfigurable(auth, this.#options.integrations.deviceIdsOf({ integration: id }));
  }

  #requireInstalled(id: string): CommunityRecord {
    const record = this.#options.storage.community.get(id);
    if (record?.current) return record;
    if (this.#options.shipped.has(id)) throw officialIntegration();
    throw new ApiError(404, 'unknown_integration', 'No such community integration is installed');
  }

  #repositoryOf(id: string): string {
    if (this.#options.shipped.has(id)) throw officialIntegration();
    const record = this.#options.storage.community.get(id);
    const repository = record?.current ? record.repository : (this.#listing.find(id)?.repository ?? record?.repository);
    if (!repository) throw new ApiError(404, 'unknown_integration', 'The store has no such integration');
    return repository;
  }

  #requirePreview({ user }: Auth, id: string): Preview {
    const preview = this.#previews.get(id);
    if (preview?.userId !== user.id) {
      throw new ApiError(404, 'unknown_preview', 'This preview was used, cancelled or has expired: ask for another');
    }
    return preview;
  }

  async #dropPreview(id: string): Promise<void> {
    const preview = this.#previews.get(id);
    if (!preview) return;
    clearTimeout(preview.expiry);
    this.#previews.delete(id);
    await this.#options.folder.discard(preview.folder);
  }

  // --- What is shown

  #listRecords(): CommunityRecord[] {
    return this.#options.storage.community.list();
  }

  #isEnabled(id: string): boolean {
    const { integrations, storage } = this.#options;
    return integrations.has(id) ? integrations.get(id).enabled : storage.integrations.listEnabled().includes(id);
  }

  #view(): StoreView {
    const integrations = this.#listItems();
    const { source, state, readAt, ignored } = this.#listing;
    const { isAutomatic: automatic, isRunning: running, checkedAt } = this.#checks;
    return {
      index: { source, state, readAt, ignored },
      checks: { automatic, running, checkedAt, rateLimitedUntil: this.#options.github?.rateLimitedUntil ?? null },
      updates: integrations.filter(({ updateAvailable }) => updateAvailable).length,
      integrations,
    };
  }

  #listItems(): StoreItem[] {
    const { shipped, integrations, projectRepository } = this.#options;
    const issuesUrl = toIssuesUrl(toText(projectRepository));
    const records = new Map(this.#listRecords().map((record) => [record.id, record]));
    const items: StoreItem[] = [...shipped].map((id) => {
      const { manifest, enabled, error, entries } = integrations.get(id);
      const { name, version, description = null } = manifest;
      // Broken here is not itself: a community one of the same id was installed before, and is left unused.
      const broken = this.#broken.get(id) ?? null;
      const operation = this.#operations.get(id) ?? null;
      return { ...NOTHING, id, name, description, source: 'official', issuesUrl, version, enabled, error, entries, broken, operation };
    });
    for (const record of records.values()) {
      if (shipped.has(record.id)) continue;
      // Once removed, only worth a line of its own while it left something behind.
      if (record.current !== null || integrations.countEntries(record.id) > 0) items.push(this.#describe(record));
    }
    const shown = new Set(items.map(({ id }) => id));
    for (const { id, name, description, repository } of this.#listing.entries) {
      if (shown.has(id)) continue;
      const entries = integrations.countEntries(id);
      items.push({ ...NOTHING, id, name, description, source: 'listed', repository, issuesUrl: toIssuesUrl(repository), entries });
    }
    return items;
  }

  #describe(record: CommunityRecord): StoreItem {
    const { id, current, previous } = record;
    const { integrations } = this.#options;
    const inIndex = this.#listing.find(id);
    const repository = current ? record.repository : (inIndex?.repository ?? record.repository);
    const isListed = inIndex !== undefined && isSameRepository(inIndex.repository, repository);
    const view = current && !this.#broken.has(id) && integrations.has(id) ? integrations.get(id) : undefined;
    const known = current ? this.#checks.of(record) : undefined;
    const available = known?.version ?? null;
    return {
      ...NOTHING,
      id,
      name: view?.manifest.name ?? (isListed ? inIndex.name : record.name),
      description: view?.manifest.description ?? (isListed ? inIndex.description : null),
      source: isListed ? 'listed' : 'address',
      repository,
      issuesUrl: toIssuesUrl(repository),
      version: current?.version ?? null,
      installedAt: current?.installedAt ?? null,
      sha256: current?.sha256 ?? null,
      enabled: current !== null && this.#isEnabled(id),
      error: view?.error ?? null,
      entries: integrations.countEntries(id),
      availableVersion: available,
      availableSince: known?.publishedAt ?? null,
      updateAvailable: current !== null && available !== null && compareVersions(available, current.version) > 0,
      checkError: known?.error ?? null,
      previousVersion: previous?.version ?? null,
      broken: this.#broken.get(id) ?? null,
      operation: this.#operations.get(id) ?? null,
      failure: this.#failures.get(id) ?? null,
    };
  }

  #publish(): void {
    if (this.#isClosed) return;
    const view = this.#view();
    const { index, checks, updates, integrations } = view;
    const state: TopicState = {
      updates,
      checking: checks.running,
      checkedAt: toTime(checks.checkedAt),
      automaticCheck: checks.automatic,
      rateLimitedUntil: toTime(checks.rateLimitedUntil),
      'index.state': index.state,
      'index.readAt': toTime(index.readAt),
      ...this.#downloadState(),
      // What has no key of its own: read the list again when it changes.
      revision: digestOf(integrations),
    };
    for (const item of integrations) {
      const key = `item.${item.id}`;
      state[`${key}.source`] = item.source;
      state[`${key}.version`] = item.version;
      state[`${key}.enabled`] = item.enabled;
      state[`${key}.available`] = item.availableVersion;
      state[`${key}.update`] = item.updateAvailable;
      state[`${key}.previous`] = item.previousVersion;
      state[`${key}.broken`] = item.broken?.code ?? null;
      state[`${key}.failed`] = item.failure?.version ?? null;
      state[`${key}.operation`] = item.operation;
    }
    for (const key of Object.keys(this.#options.state.read(STORE_TOPIC) ?? {})) if (!(key in state)) this.#writer.delete(key);
    this.#writer.update(state);
  }

  #downloadState(): TopicState {
    const { repository = null, received = null, total = null } = this.#download ?? {};
    return { 'download.repository': repository, 'download.received': received, 'download.total': total };
  }

  /** Several times a second: the rest has not changed. */
  #publishDownload(): void {
    if (!this.#isClosed) this.#writer.update(this.#downloadState());
  }
}

const NOTHING = {
  repository: null,
  issuesUrl: null,
  version: null,
  installedAt: null,
  sha256: null,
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
} as const satisfies Partial<StoreItem>;

function officialIntegration(): ApiError {
  return new ApiError(409, 'official_integration', 'It comes with the server and changes only with it');
}

/** Returns what confirmed it. Throws when either says something else. */
function checkDigests(sha256: string, { digest }: Release, pinned: string | undefined): PreviewView['checkedAgainst'] {
  if ((digest !== null && digest !== sha256) || (pinned !== undefined && pinned !== sha256)) {
    throw new ApiError(422, 'digest_mismatch', 'The archive is not the one that was published');
  }
  return [...(pinned === undefined ? [] : ['index' as const]), ...(digest === null ? [] : ['github' as const])];
}

function toTime(moment: number | null): string | null {
  return moment === null ? null : new Date(moment).toISOString();
}

function digestOf(items: readonly StoreItem[]): string {
  return createHash('sha256').update(JSON.stringify(items)).digest('hex').slice(0, 16);
}
