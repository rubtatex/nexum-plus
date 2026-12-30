import { ApiError } from '../api/errors.ts';
import type { SettingRepository } from '../storage/storage.ts';
import { versionOfTag, type GitHub, type PublishedRelease } from '../store/github.ts';
import type { Repository } from '../store/repository.ts';
import { toPlainLines } from '../store/texts.ts';
import { compareVersions } from '../store/versions.ts';
import { parseReleaseSummary, SUMMARY_MAX_BYTES, toSummaryName, type ReleaseSummary } from './release-files.ts';

const CHECKS = 'update-checks';
const AUTOMATIC = 'update-automatic-check';
export const NOTES_MAX_LENGTH = 16_000;

/** The latest release, as last read. */
export interface LatestRelease {
  version: string;
  tag: string;
  notes: string;
  publishedAt: number | null;
  /** Null when its description could not be read: it is then not known whether this server can go to it. */
  summary: ReleaseSummary | null;
  /** It is described in a way this server cannot read: only its own installer can bring it. */
  isForInstaller: boolean;
}

interface Stored {
  repository: string;
  etag: string | null;
  /** The last time GitHub answered. */
  checkedAt: number | null;
  latest: LatestRelease | null;
}

export interface ServerCheckTimers {
  /** After the start, when everything else is done. */
  firstMs: number;
  /** How often the server looks whether it is time. */
  tickMs: number;
  dailyMs: number;
  /** After a failure. */
  retryMs: number;
}
const TIMERS: ServerCheckTimers = { firstMs: 60_000, tickMs: 10 * 60_000, dailyMs: 24 * 3_600_000, retryMs: 3_600_000 };
/** A second request that soon would learn nothing. */
const SHORTEST_INTERVAL_MS = 10_000;

export interface ServerChecksOptions {
  /** The one of the store: GitHub counts what comes from this address, whoever asks. */
  github: GitHub | undefined;
  repository: Repository;
  settings: SettingRepository;
  version: string;
  onChange: () => void;
  onError: (error: unknown) => void;
  timers?: Partial<ServerCheckTimers> | undefined;
}

/** Asks GitHub whether there is a later version of the server. Learns, and never downloads one. */
export class ServerChecks {
  readonly #options: ServerChecksOptions;
  readonly #timers: ServerCheckTimers;
  #stored: Stored;
  #error: string | null = null;
  #attemptedAt: number | null = null;
  #running: Promise<void> | undefined;
  #first: NodeJS.Timeout | undefined;
  #tick: NodeJS.Timeout | undefined;
  #isStopped = false;

  constructor(options: ServerChecksOptions) {
    this.#options = options;
    this.#timers = { ...TIMERS, ...options.timers };
    const repository = `${options.repository.owner}/${options.repository.name}`;
    const stored = options.settings.get(CHECKS) as Stored | undefined;
    this.#stored = stored?.repository === repository ? stored : { repository, etag: null, checkedAt: null, latest: null };
  }

  get isRunning(): boolean {
    return this.#running !== undefined;
  }

  get checkedAt(): number | null {
    return this.#stored.checkedAt;
  }

  /** The code of what went wrong the last time. What is known is then from an earlier check. */
  get error(): string | null {
    return this.#error;
  }

  /** Later than the version running, or undefined. */
  get available(): LatestRelease | undefined {
    const { latest } = this.#stored;
    return latest && compareVersions(latest.version, this.#options.version) > 0 ? latest : undefined;
  }

  get isAutomatic(): boolean {
    return this.#options.settings.get(AUTOMATIC) !== false;
  }

  setAutomatic(isAutomatic: boolean): void {
    this.#options.settings.set(AUTOMATIC, isAutomatic);
    this.#options.onChange();
  }

  start(): void {
    if (!this.#options.github) return;
    const runIfDue = () => {
      if (this.isAutomatic && isOlder(this.checkedAt, this.#timers.dailyMs) && isOlder(this.#attemptedAt, this.#timers.retryMs)) this.run();
    };
    this.#first = setTimeout(runIfDue, this.#timers.firstMs).unref();
    this.#tick = setInterval(runIfDue, this.#timers.tickMs).unref();
  }

  /** Nothing is written any more: the storage may be closed. */
  stop(): void {
    this.#isStopped = true;
    clearTimeout(this.#first);
    clearInterval(this.#tick);
  }

  /** Starts a check in the background, unless one is running or has just ended, or GitHub asks to wait. */
  run(): void {
    const { github, onChange, onError } = this.#options;
    if (!github || this.#isStopped || this.#running || github.rateLimitedUntil !== null) return;
    if (!isOlder(this.#attemptedAt, SHORTEST_INTERVAL_MS)) return;
    this.#running = this.#check(github)
      .catch(onError)
      .finally(() => {
        this.#running = undefined;
        onChange();
      });
    onChange();
  }

  async settled(): Promise<void> {
    await this.#running;
  }

  async #check(github: GitHub): Promise<void> {
    this.#attemptedAt = Date.now();
    const { repository } = this.#options;
    try {
      const { value, etag } = await github.readRelease(repository, { etag: this.#stored.etag });
      const latest = value ? await this.#describe(github, value) : this.#stored.latest;
      // Without the tag as long as something is missing, so that the next check asks for everything.
      this.#save({ etag: latest?.summary ? etag : null, latest, checkedAt: Date.now() });
      this.#error = null;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.code === 'rate_limited') return;
      this.#error = error.code;
      // Nothing was ever released, or what was is gone.
      if (error.code === 'no_release' || error.code === 'unknown_repository') this.#save({ etag: null, latest: null, checkedAt: Date.now() });
    } finally {
      this.#attemptedAt = Date.now();
    }
  }

  async #describe(github: GitHub, release: PublishedRelease): Promise<LatestRelease> {
    const { tag, publishedAt } = release;
    const version = versionOfTag(tag);
    if (version === undefined) throw new ApiError(422, 'bad_release', 'The tag of the latest release is not a version');
    const notes = toPlainLines(release.notes, NOTES_MAX_LENGTH);
    // Not worth a request for the version that is running, or one before.
    const isLater = compareVersions(version, this.#options.version) > 0;
    const known = { version, tag, publishedAt, notes, isForInstaller: false };
    try {
      return { ...known, summary: isLater ? await readSummary(github, this.#options.repository, release) : null };
    } catch (error) {
      if (error instanceof ApiError && error.code === 'installer_needed') return { ...known, summary: null, isForInstaller: true };
      throw error;
    }
  }

  #save(change: Partial<Stored>): void {
    if (this.#isStopped) return;
    this.#stored = { ...this.#stored, ...change };
    this.#options.settings.set(CHECKS, this.#stored);
  }
}

/** Null when the release has none, or one that cannot be used. */
export async function readSummary(github: GitHub, repository: Repository, { tag }: Pick<PublishedRelease, 'tag'>): Promise<ReleaseSummary | null> {
  const version = versionOfTag(tag);
  if (version === undefined) return null;
  const text = await github.readFile(repository, { tag, fileName: toSummaryName(version) }, SUMMARY_MAX_BYTES);
  if (text === undefined) return null;
  try {
    const summary = parseReleaseSummary(text);
    return summary.version === version ? summary : null;
  } catch (error) {
    if (error instanceof ApiError && error.code === 'bad_release') return null;
    throw error;
  }
}

/** The clock of a Raspberry Pi may jump: a moment in the future is no moment at all. */
function isOlder(moment: number | null, durationMs: number): boolean {
  if (moment === null) return true;
  const age = Date.now() - moment;
  return age < 0 || age >= durationMs;
}
