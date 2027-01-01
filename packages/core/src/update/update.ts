import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, readFile, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { isVersion } from '@nexumplus/sdk/pack';
import type { FastifyBaseLogger } from 'fastify';
import type { Auth } from '../access/accounts.ts';
import type { Permission } from '../access/permissions.ts';
import { ApiError, type Blocker } from '../api/errors.ts';
import { HISTORY_FORMAT } from '../history/history-file.ts';
import { GENERAL_STOP_SETTING, type GeneralStop } from '../safety/general-stop.ts';
import type { StateStore, TopicWriter } from '../state/state-store.ts';
import { amendBackup, listSessionsIn } from '../storage/backup.ts';
import { DATABASE_FORMAT } from '../storage/migrations.ts';
import { COMPARED, type Difference, type Storage } from '../storage/storage.ts';
import { versionOfTag, type GitHub, type PublishedRelease } from '../store/github.ts';
import type { Repository } from '../store/repository.ts';
import type { Store } from '../store/store.ts';
import { toPlainLines } from '../store/texts.ts';
import { unpack } from '../store/unpack.ts';
import { compareVersions } from '../store/versions.ts';
import { Backups, type Backup } from './backups.ts';
import type { Driving } from './driving.ts';
import type { Change, Installation, Outcome } from './installation.ts';
import {
  ARCHITECTURES,
  findSum,
  parseReleaseInfo,
  SERVER_ARCHIVE_LIMITS,
  SERVER_RULES,
  SUMMARY_MAX_BYTES,
  SUMS_NAME,
  toServerArchiveName,
  type Architecture,
  type ReleaseInfo,
} from './release-files.ts';
import { NOTES_MAX_LENGTH, readSummary, ServerChecks, type ServerCheckTimers } from './server-checks.ts';

export const UPDATE_TOPIC = 'system/update';
const OUTCOME = 'update-outcome';
const PREVIEW_LIFETIME_MS = 30 * 60_000;
/** 60 MB at 40 KB a second. */
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;
const PROGRESS_STEP_BYTES = 256 * 1024;
/** Left free for the backup, the database that grows, and the rest of the machine. */
const SPARE_BYTES = 100 * 1024 * 1024;
/** So that clients hear that the server restarts, and whoever asked gets an answer. */
const RESTART_DELAY_MS = 500;
/** A version that fails within its first seconds must not have been called good. */
const CONFIRM_AFTER_MS = 5_000;
const NAMES_SHOWN = 100;

export const STEPS = ['downloading', 'checking', 'unpacking', 'restarting'] as const;
export type Step = (typeof STEPS)[number];

export interface AvailableVersion {
  version: string;
  publishedAt: number | null;
  notes: string;
  /** Of the archive for this machine; null when it is not known. */
  size: number | null;
  /** The one to install now: this one, or one that must come before. Null when this server cannot install it. */
  next: string | null;
  /** Why it cannot. */
  obstacle: 'installer_needed' | 'unsupported_architecture' | 'incomplete_release' | null;
}

export interface UpdateView {
  version: string;
  /** Whether this server can change its own version. */
  installation: 'installer' | 'hand';
  checks: { automatic: boolean; running: boolean; checkedAt: number | null; rateLimitedUntil: number | null; error: string | null };
  available: AvailableVersion | null;
  previous: { version: string; savedAt: number } | null;
  step: Step | null;
  target: string | null;
  download: { received: number; total: number } | null;
  /** A version that has just been started, and may still give way to the one before. */
  settling: boolean;
  outcome: (Outcome & { read: boolean }) | null;
}

export interface UpdatePreview {
  id: string;
  version: string;
  installedVersion: string;
  sha256: string;
  size: number;
  publishedAt: number | null;
  notes: string;
  checkedAgainst: ('release' | 'github')[];
  nodeVersion: string;
  /** The present version could not read the data any more, which is why it is saved. */
  convertsData: boolean;
  expiresAt: number;
  blockers: Blocker[];
}

export interface LostKind {
  kind: (typeof COMPARED)[number];
  counts: { added: number; changed: number; removed: number };
  /** Null for someone who may not see these things. */
  names: Difference | null;
}

export interface ReturnPreview {
  version: string;
  savedAt: number;
  lost: LostKind[];
  settingsChanged: boolean;
  /** `set_aside`: the previous version cannot read it, and begins another. */
  history: 'kept' | 'set_aside';
  blockers: Blocker[];
}

export interface UpdateOptions {
  installation: Installation | undefined;
  version: string;
  /** Holds the database, the integrations and the history. */
  dataPath: string;
  repository: Repository;
  github: GitHub | undefined;
  storage: Storage;
  store: Store;
  driving: Driving;
  generalStop: GeneralStop;
  state: StateStore;
  log: FastifyBaseLogger;
  /** Ends the server, which the service manager then starts again. Whoever ends it calls `commit` once all is closed. */
  restart?: (() => void) | undefined;
  architecture?: string | undefined;
  timers?: Partial<ServerCheckTimers> | undefined;
  previewLifetimeMs?: number | undefined;
  restartDelayMs?: number | undefined;
  /** How much room there is on the disk of a folder. */
  readFreeBytes?: ((path: string) => Promise<number>) | undefined;
  /** Gives the version of a Node binary by running it. */
  probe?: ((path: string) => Promise<string>) | undefined;
}

/** The backup is made at the last moment. */
type PlannedChange = Omit<Change, 'starts' | 'backup'>;

interface Preview {
  readonly view: Omit<UpdatePreview, 'blockers'>;
  readonly userId: string;
  readonly folder: string;
  readonly expiry: NodeJS.Timeout;
}

/** Who may see the names of what a return loses. */
const SEEN_WITH: Record<(typeof COMPARED)[number], Permission> = {
  devices: 'devices.view',
  automations: 'devices.view',
  blueprints: 'automations.manage',
  dashboards: 'dashboards.edit',
  integrations: 'integrations.manage',
  entries: 'integrations.manage',
  accounts: 'users.manage',
  roles: 'users.manage',
  tokens: 'users.manage',
};

/**
 * Changes the version of the server: finds, checks and prepares one, then hands over to the start script by writing down what
 * is to be done. Nothing begins without someone asking, nor while a device is being driven, and nothing here forces it.
 */
export class ServerUpdate {
  readonly #options: UpdateOptions;
  readonly #installation: Installation | undefined;
  readonly #checks: ServerChecks;
  readonly #backups: Backups;
  readonly #writer: TopicWriter;
  readonly #work = new Set<Promise<unknown>>();
  #preview: Preview | undefined;
  #step: Step | null = null;
  #target: string | null = null;
  #download: { received: number; total: number } | undefined;
  /** Decided, and done once everything is closed. */
  #planned: PlannedChange | undefined;
  /** This version was just put in place, and has not said yet that it works. */
  #settling: Change | undefined;
  #confirming: NodeJS.Timeout | undefined;
  #isClosed = false;

  constructor(options: UpdateOptions) {
    this.#options = options;
    const { installation, github, repository, storage, version, state, log, timers, dataPath, generalStop } = options;
    this.#installation = installation;
    this.#backups = new Backups(dataPath);
    this.#checks = new ServerChecks({
      github,
      repository,
      settings: storage.settings,
      version,
      timers,
      onChange: () => this.#publish(),
      onError: (error) => log.error({ err: error }, 'could not look for a later version'),
    });
    this.#writer = state.define({ name: UPDATE_TOPIC, permission: 'system.view' });
    this.#takeOutcome();
    const change = installation?.readChange();
    if (change?.to === version) this.#settling = change;
    // Were this version undone, a stop asked meanwhile would be forgotten with it.
    generalStop.onChange(() => {
      if (this.#settling) this.#amend(this.#settling.backup, { settings: this.#stopSetting() });
    });
    this.#publish();
  }

  /** Whether the version before may still come back by itself: nothing it could not read may be written elsewhere than in the database. */
  get isSettling(): boolean {
    return this.#settling !== undefined;
  }

  /** Whether `commit` has something to do. */
  get isPlanned(): boolean {
    return this.#planned !== undefined;
  }

  start(): void {
    this.#checks.start();
    if (!this.#settling) this.#clean();
  }

  close(): void {
    this.#isClosed = true;
    this.#checks.stop();
    clearTimeout(this.#confirming);
    clearTimeout(this.#preview?.expiry);
  }

  async settled(): Promise<void> {
    await Promise.allSettled([this.#checks.settled(), ...this.#work]);
  }

  /** Call once the server answers. `onConfirmed` is called when this version is there to stay, at once if it already was. */
  confirmStart(onConfirmed: () => void, afterMs = CONFIRM_AFTER_MS): void {
    if (!this.#settling) {
      onConfirmed();
      return;
    }
    this.#confirming = setTimeout(() => {
      try {
        this.#confirm();
        onConfirmed();
      } catch (error) {
        // The start script then counts one more start, and goes back in the end.
        this.#options.log.error({ err: error }, 'this version could not be confirmed');
      }
    }, afterMs);
  }

  #confirm(): void {
    const [installation, change] = [this.#installation!, this.#settling!];
    const { kind, from, to } = change;
    // In an order where each step can be done again. Only one step back is ever kept.
    installation.setPrevious(kind === 'update' ? from : null);
    this.#saveOutcome({ result: 'done', kind, from, to, reason: null, message: null, data: kind === 'return' ? 'restored' : 'kept', at: Date.now() });
    installation.settleChange();
    this.#settling = undefined;
    this.#options.log.info({ kind, from, to }, 'the new version works');
    this.#clean();
    this.#publish();
  }

  // --- Reading

  read(): UpdateView {
    const { version, github } = this.#options;
    const { isAutomatic: automatic, isRunning: running, checkedAt, error } = this.#checks;
    const kept = this.#findPrevious();
    return {
      version,
      installation: this.#installation && this.#options.restart ? 'installer' : 'hand',
      checks: { automatic, running, checkedAt, rateLimitedUntil: github?.rateLimitedUntil ?? null, error },
      available: this.#describeAvailable(),
      previous: kept ? { version: kept.version, savedAt: kept.at } : null,
      step: this.#step,
      target: this.#target,
      download: this.#download ?? null,
      settling: this.isSettling,
      outcome: this.#readStoredOutcome() ?? null,
    };
  }

  check(): UpdateView {
    this.#checks.run();
    return this.read();
  }

  setAutomatic(isAutomatic: boolean): UpdateView {
    this.#checks.setAutomatic(isAutomatic);
    return this.read();
  }

  noteOutcomeRead(): UpdateView {
    const outcome = this.#readStoredOutcome();
    if (outcome && !outcome.read) this.#options.storage.settings.set(OUTCOME, { ...outcome, read: true });
    this.#publish();
    return this.read();
  }

  #describeAvailable(): AvailableVersion | null {
    const latest = this.#checks.available;
    if (!latest) return null;
    const { version, publishedAt, notes, summary, isForInstaller } = latest;
    const archive = summary?.archives[this.#architecture as Architecture];
    const obstacle =
      isForInstaller || (summary && this.#installation && summary.layout !== this.#installation.layout)
        ? 'installer_needed'
        : !summary
          ? 'incomplete_release'
          : !archive
            ? 'unsupported_architecture'
            : null;
    const isDirect = summary !== null && compareVersions(this.#options.version, summary.minimumVersion) >= 0;
    // What comes in between may be made for the present installation when the latest is not.
    const next = summary && !isDirect ? summary.minimumVersion : obstacle ? null : version;
    return { version, publishedAt, notes, size: archive?.size ?? null, next, obstacle };
  }

  get #architecture(): string {
    return this.#options.architecture ?? process.arch;
  }

  // --- Preparing

  /** Downloads a version, checks and unpacks it, and tells what would be installed. Nothing of it is in use yet. */
  preview(auth: Auth, wanted?: string): Promise<UpdatePreview> {
    return this.#track(this.#prepare(auth, wanted));
  }

  async #prepare(auth: Auth, wanted: string | undefined): Promise<UpdatePreview> {
    const { github, repository, version, log } = this.#options;
    const installation = this.#requireInstallation();
    if (wanted !== undefined && !isVersion(wanted)) throw new ApiError(400, 'invalid_version', 'Not a version such as 1.4.0');
    if (!github) throw new ApiError(502, 'github_unreachable', 'This server does not reach GitHub');
    this.#requireIdle();
    this.#begin('checking', wanted ?? null);
    let folder: string | undefined;
    try {
      await this.#dropPreview();
      const { value } = await github.readRelease(repository, wanted === undefined ? {} : { tag: `v${wanted}` });
      const release = value!;
      const { archive, info: expected } = await this.#requireInstallable(github, release, wanted);
      this.#target = expected.version;
      await this.#requireRoom(archive.size + archive.unpackedSize);

      const id = randomUUID();
      folder = await installation.createIncoming(id);
      const file = join(folder, 'archive.tar.gz');
      this.#begin('downloading', expected.version, { received: 0, total: archive.size });
      let shown = 0;
      const limits = { maxBytes: Math.min(archive.size, SERVER_ARCHIVE_LIMITS.archiveBytes), timeoutMs: DOWNLOAD_TIMEOUT_MS };
      const sha256 = await github.download(
        repository,
        { tag: release.tag, fileName: archive.fileName },
        file,
        (received) => {
          if (received - shown < PROGRESS_STEP_BYTES && received < archive.size) return;
          shown = received;
          this.#download = { received, total: archive.size };
          this.#publish();
        },
        limits,
      );
      this.#begin('checking', expected.version);
      if (archive.sums.some((sum) => sum !== sha256)) throw digestMismatch();

      this.#begin('unpacking', expected.version);
      const content = join(folder, 'content');
      await unpack(file, content, SERVER_RULES);
      await installation.delete(file);
      const info = await this.#requireContent(content, expected.version);

      if (this.#isClosed) throw new ApiError(503, 'server_stopping', 'The server is stopping');
      const lifetimeMs = this.#options.previewLifetimeMs ?? PREVIEW_LIFETIME_MS;
      const view = {
        id,
        version: info.version,
        installedVersion: version,
        sha256,
        size: archive.size,
        publishedAt: release.publishedAt,
        notes: toPlainLines(release.notes, NOTES_MAX_LENGTH),
        checkedAgainst: archive.checkedAgainst,
        nodeVersion: info.node,
        convertsData: info.data.database > DATABASE_FORMAT || info.data.history > HISTORY_FORMAT,
        expiresAt: Date.now() + lifetimeMs,
      };
      const expiry = setTimeout(() => void this.#dropPreview(), lifetimeMs).unref();
      this.#preview = { view, userId: auth.user.id, folder, expiry };
      log.info({ version: info.version, sha256, user: auth.user.id }, 'a later version is ready to be installed');
      return { ...view, blockers: this.#options.driving.list() };
    } catch (error) {
      if (folder) await installation.delete(folder).catch((failure: unknown) => log.warn({ err: failure }, 'folder not deleted'));
      const known = toKnownError(error);
      log.info({ wanted, code: (known as Partial<ApiError>).code, user: auth.user.id }, 'the later version was not prepared');
      throw known;
    } finally {
      this.#begin(null, null);
    }
  }

  /** What can be known before downloading it. */
  async #requireInstallable(github: GitHub, release: PublishedRelease, wanted: string | undefined) {
    const { repository, version } = this.#options;
    const offered = versionOfTag(release.tag);
    if (offered === undefined || (wanted !== undefined && offered !== wanted)) {
      throw new ApiError(422, 'version_mismatch', 'The tag of the release is not the version that was asked');
    }
    if (compareVersions(offered, version) <= 0) throw notLater();
    const summary = await readSummary(github, repository, release);
    if (!summary) throw new ApiError(422, 'incomplete_release', 'The release does not say what it holds: it may still be being published');
    this.#requireCompatible(summary);
    const about = summary.archives[this.#architecture as Architecture];
    const fileName = ARCHITECTURES.some((known) => known === this.#architecture) ? toServerArchiveName(offered, this.#architecture as Architecture) : '';
    const file = release.files.find((other) => other.fileName === fileName);
    if (!about || about.fileName !== fileName) {
      throw new ApiError(409, 'unsupported_architecture', `This release has nothing for ${this.#architecture}`);
    }
    const sums = await github.readFile(repository, { tag: release.tag, fileName: SUMS_NAME }, SUMMARY_MAX_BYTES);
    const sum = sums === undefined ? undefined : findSum(sums, fileName);
    if (!file || !sum) throw new ApiError(422, 'incomplete_release', 'The archive or its SHA-256 is missing from the release');
    if (about.size !== file.size || about.size > SERVER_ARCHIVE_LIMITS.archiveBytes || about.unpackedSize > SERVER_ARCHIVE_LIMITS.unpackedBytes) {
      throw new ApiError(422, 'too_large', 'The archive does not have the size it should');
    }
    if (about.sha256 !== sum || (file.digest !== null && file.digest !== sum)) throw digestMismatch();
    const checkedAgainst: UpdatePreview['checkedAgainst'] = file.digest === null ? ['release'] : ['release', 'github'];
    return { info: summary, archive: { ...about, sums: [sum], checkedAgainst } };
  }

  #requireCompatible({ minimumVersion, layout, version }: Pick<ReleaseInfo, 'minimumVersion' | 'layout' | 'version'>): void {
    if (compareVersions(this.#options.version, minimumVersion) < 0) {
      throw new ApiError(409, 'too_old', `Install version ${minimumVersion} before ${version}`, { version: minimumVersion });
    }
    if (layout !== this.#installation!.layout) {
      throw new ApiError(409, 'installer_needed', 'This version changes the service itself: run the installer again');
    }
  }

  /** The archive speaks for itself: everything is checked again on what it holds. */
  async #requireContent(content: string, version: string): Promise<ReleaseInfo> {
    const read = (file: string) => readFile(join(content, file), 'utf8').catch(() => undefined);
    const text = await read('release.json');
    const node = join(content, 'bin', 'node');
    if (text === undefined || (await read('packages/core/dist/main.js')) === undefined) {
      throw new ApiError(422, 'bad_release', 'The archive does not hold a server');
    }
    const info = parseReleaseInfo(text);
    if (info.version !== version) throw new ApiError(422, 'version_mismatch', 'The archive holds another version than the release');
    if (info.arch !== this.#architecture) throw new ApiError(422, 'wrong_architecture', `The archive is for ${info.arch}`);
    this.#requireCompatible(info);
    let answer: string;
    try {
      await chmod(node, 0o755);
      answer = await (this.#options.probe ?? probe)(node);
    } catch (error) {
      this.#options.log.warn({ err: error }, 'the Node of the later version does not run');
      throw new ApiError(422, 'not_runnable', 'This version does not run on this machine: its system may be too old');
    }
    if (answer !== `v${info.node}`) throw new ApiError(422, 'bad_release', 'The archive does not hold the Node it says');
    return info;
  }

  async cancelPreview(auth: Auth, id: string): Promise<void> {
    this.#requirePreview(auth, id);
    await this.#dropPreview();
  }

  // --- Changing

  /** Installs what a preview showed, and only that. The server restarts a moment later. */
  confirm(auth: Auth, id: string, sha256: string): Promise<UpdateView> {
    return this.#track(this.#install(auth, id, sha256));
  }

  async #install(auth: Auth, id: string, sha256: string): Promise<UpdateView> {
    const installation = this.#requireInstallation();
    this.#requireIdle();
    const { view, folder, expiry } = this.#requirePreview(auth, id);
    if (view.sha256 !== sha256) throw new ApiError(409, 'preview_mismatch', 'This is not the SHA-256 of what was shown');
    this.#requireNothingDriven();
    this.#begin('checking', view.version);
    clearTimeout(expiry);
    this.#preview = undefined;
    try {
      await this.#requireRoom(0);
      await installation.place(join(folder, 'content'), view.version);
      await installation.delete(folder);
      // Again: someone may have started something meanwhile. From here to the restart nothing can.
      this.#requireNothingDriven();
    } catch (error) {
      this.#begin(null, null);
      await installation.clean();
      throw toKnownError(error);
    }
    this.#restartFor(auth, { kind: 'update', from: this.#options.version, to: view.version, restore: null, aside: null });
    return this.read();
  }

  /** What going back would lose. */
  describeReturn(auth: Auth): ReturnPreview {
    this.#requireInstallation();
    const backup = this.#requirePrevious();
    const { settings, ...differences } = this.#options.storage.compareWith(backup.database!);
    const cut = (names: string[]) => names.slice(0, NAMES_SHOWN);
    const lost = COMPARED.flatMap((kind): LostKind[] => {
      const { added, changed, removed } = differences[kind];
      if (added.length + changed.length + removed.length === 0) return [];
      const maySee = auth.permissions.has(SEEN_WITH[kind]);
      return [
        {
          kind,
          counts: { added: added.length, changed: changed.length, removed: removed.length },
          names: maySee ? { added: cut(added), changed: cut(changed), removed: cut(removed) } : null,
        },
      ];
    });
    return {
      version: backup.version,
      savedAt: backup.at,
      lost,
      settingsChanged: settings,
      history: this.#asideFor(backup.version) ? 'set_aside' : 'kept',
      blockers: this.#options.driving.list(),
    };
  }

  /** Returns to the version before, with the data it left. One step only. */
  goBack(auth: Auth, version: string): UpdateView {
    this.#requireInstallation();
    this.#requireIdle();
    const backup = this.#requirePrevious();
    if (backup.version !== version) throw new ApiError(409, 'no_previous_version', 'This version is not the one that was kept');
    this.#requireNothingDriven();
    this.#restartFor(auth, { kind: 'return', from: this.#options.version, to: version, restore: backup.name, aside: this.#asideFor(version) });
    return this.read();
  }

  #asideFor(version: string): Change['aside'] {
    return this.#installation!.readInfo(version)!.data.history < HISTORY_FORMAT ? 'history' : null;
  }

  #restartFor(auth: Auth, planned: PlannedChange): void {
    const { generalStop, log, restart, restartDelayMs = RESTART_DELAY_MS } = this.#options;
    generalStop.refuseCommands();
    this.#planned = planned;
    const { kind, from, to } = planned;
    log.info({ kind, from, to, user: auth.user.id }, 'restarting to change version');
    this.#begin('restarting', to);
    setTimeout(() => restart!(), restartDelayMs);
  }

  /**
   * Last thing before the server ends, when nothing writes any more: saves the data, then writes down what the start script
   * has to do. If anything fails, nothing is written, and the same version starts again and tells why.
   */
  async commit(): Promise<void> {
    const planned = this.#planned;
    if (!planned) return;
    const { storage, log } = this.#options;
    const { kind, from, to, restore } = planned;
    try {
      const backup = await this.#backups.make({ version: from, before: to, copy: (path) => storage.backUpTo(path) });
      if (restore) {
        // Neither the general stop nor a session that was ended follow the data back.
        this.#amend(restore, { settings: this.#stopSetting(), keptSessions: listSessionsIn(backup.database!) });
      }
      this.#installation!.writeChange({ ...planned, backup: backup.name });
      log.info({ kind, from, to, backup: backup.name }, 'the data is saved: the other version starts next');
    } catch (error) {
      log.error({ err: error, kind, to }, 'the data could not be saved: the version does not change');
      this.#saveFailure(planned, 'backup_failed', error instanceof Error ? error.message : String(error));
    }
    this.#planned = undefined;
  }

  /** The server hangs while it stops, and is about to be ended: whoever asked must know why nothing changed. */
  giveUp(): void {
    if (this.#planned) this.#saveFailure(this.#planned, 'stop_timeout', null);
  }

  // ---

  #requireInstallation(): Installation {
    if (!this.#installation || !this.#options.restart) {
      throw new ApiError(409, 'not_managed', 'This server was not put here by the installer: update it the way it was installed');
    }
    return this.#installation;
  }

  #requireIdle(): void {
    if (this.#isClosed) throw new ApiError(503, 'server_stopping', 'The server is stopping');
    if (this.#step !== null || this.#settling) throw new ApiError(409, 'update_in_progress', 'A change of version is under way');
    if (this.#options.store.isBusy) throw new ApiError(409, 'store_busy', 'An integration is being installed or removed');
  }

  #requireNothingDriven(): void {
    const blockers = this.#options.driving.list();
    if (blockers.length > 0) throw new ApiError(409, 'device_in_use', 'Devices are being driven: this waits for them to stop', { blockers });
  }

  #requirePreview({ user }: Auth, id: string): Preview {
    const preview = this.#preview;
    if (preview?.view.id !== id || preview.userId !== user.id) {
      throw new ApiError(404, 'unknown_preview', 'This preview was used, cancelled or has expired: ask for another');
    }
    return preview;
  }

  #requirePrevious(): Backup {
    const backup = this.#findPrevious();
    if (!backup) throw new ApiError(409, 'no_previous_version', 'There is no version to return to, or its data is missing');
    return backup;
  }

  #findPrevious(): Backup | undefined {
    const version = this.#installation?.previous;
    return version === undefined || this.#settling ? undefined : this.#backups.find(version, this.#options.version);
  }

  async #requireRoom(bytes: number): Promise<void> {
    const { dataPath, readFreeBytes = freeBytesOf } = this.#options;
    for (const [path, needed] of [[this.#installation!.versionsPath, bytes + SPARE_BYTES], [dataPath, SPARE_BYTES]] as const) {
      const free = await readFreeBytes(path);
      if (free < needed) throw diskFull(`${path} needs ${Math.ceil(needed / 1e6)} MB free, and has ${Math.floor(free / 1e6)}`);
    }
  }

  async #dropPreview(): Promise<void> {
    const preview = this.#preview;
    if (!preview) return;
    clearTimeout(preview.expiry);
    this.#preview = undefined;
    await this.#installation!.delete(preview.folder).catch((error: unknown) => this.#options.log.warn({ err: error }, 'folder not deleted'));
  }

  #clean(): void {
    if (!this.#installation) return;
    void this.#track(this.#installation.clean());
    try {
      this.#backups.prune(this.#findPrevious()?.name);
    } catch (error) {
      this.#options.log.warn({ err: error }, 'old backups not deleted');
    }
  }

  #stopSetting(): Record<string, unknown> {
    return { [GENERAL_STOP_SETTING]: this.#options.storage.settings.get(GENERAL_STOP_SETTING) ?? null };
  }

  #amend(backup: string, change: Parameters<typeof amendBackup>[1]): void {
    try {
      amendBackup(join(this.#backups.path, backup, 'nexum.db'), change);
    } catch (error) {
      if (!this.#settling) throw error;
      this.#options.log.error({ err: error }, 'the general stop could not be written to the backup');
    }
  }

  async #track<T>(work: Promise<T>): Promise<T> {
    this.#work.add(work);
    try {
      return await work;
    } finally {
      this.#work.delete(work);
    }
  }

  // --- What is told

  /** What the start script did while there was no server. Written to the journal, and kept until someone has read it. */
  #takeOutcome(): void {
    const taken = this.#installation?.readOutcome();
    if (!taken) return;
    this.#options.log.warn(taken.outcome, 'the version of the server was changed by the start script');
    this.#saveOutcome(taken.outcome);
    taken.forget();
  }

  #saveOutcome(outcome: Outcome): void {
    this.#options.storage.settings.set(OUTCOME, { ...outcome, message: outcome.message && toPlainLines(outcome.message, 1_000), read: false });
  }

  #saveFailure({ kind, from, to }: PlannedChange, reason: string, message: string | null): void {
    this.#saveOutcome({ result: 'failed', kind, from, to, reason, message, data: 'kept', at: Date.now() });
  }

  #readStoredOutcome(): (Outcome & { read: boolean }) | undefined {
    return this.#options.storage.settings.get(OUTCOME) as (Outcome & { read: boolean }) | undefined;
  }

  #begin(step: Step | null, target: string | null, download?: { received: number; total: number }): void {
    this.#step = step;
    this.#target = target;
    this.#download = download;
    this.#publish();
  }

  #publish(): void {
    if (this.#isClosed) return;
    const { version, installation, checks, available, previous, step, target, download, settling, outcome } = this.read();
    this.#writer.update({
      version,
      installation,
      automaticCheck: checks.automatic,
      checking: checks.running,
      checkedAt: toTime(checks.checkedAt),
      checkError: checks.error,
      rateLimitedUntil: toTime(checks.rateLimitedUntil),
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
      'outcome.at': toTime(outcome?.at ?? null),
      'outcome.read': outcome?.read ?? null,
    });
  }
}

const run = promisify(execFile);

/** Whether it runs here at all: a binary made for a later system would not. */
async function probe(path: string): Promise<string> {
  // Only for development: what `scripts/update-samples.mjs` puts there is a shell script, for the start script.
  if (process.platform === 'win32') return process.version;
  const { stdout } = await run(path, ['--version'], { timeout: 20_000, env: {} });
  return stdout.trim();
}

async function freeBytesOf(path: string): Promise<number> {
  const { bavail, bsize } = await statfs(path);
  return bavail * bsize;
}

function toKnownError(error: unknown): unknown {
  return (error as NodeJS.ErrnoException).code === 'ENOSPC' ? diskFull('The disk is full') : error;
}

function diskFull(message: string): ApiError {
  return new ApiError(507, 'disk_full', message);
}

function digestMismatch(): ApiError {
  return new ApiError(422, 'digest_mismatch', 'The archive is not the one that was published');
}

function notLater(): ApiError {
  return new ApiError(409, 'not_later', 'This version is not later than the one that is running');
}

function toTime(moment: number | null): string | null {
  return moment === null ? null : new Date(moment).toISOString();
}
