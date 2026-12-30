import { ApiError } from '../api/errors.ts';
import type { CommunityRecord, SettingRepository } from '../storage/storage.ts';
import type { GitHub, Release } from './github.ts';
import type { Listing } from './listing.ts';
import { isSameRepository, parseCoordinates } from './repository.ts';

const CHECKS = 'store-checks';
const AUTOMATIC = 'store-automatic-check';

/** What was last learnt of the repository of an integration. */
export interface KnownRelease {
  repository: string;
  etag: string | null;
  version: string | null;
  publishedAt: number | null;
  /** The code of what went wrong the last time. The version is then from an earlier check. */
  error: string | null;
}

interface Stored {
  /** When everything was last asked with success. */
  checkedAt: number | null;
  releases: Record<string, KnownRelease>;
}

export interface CheckTimers {
  /** How often the server looks whether it is time. */
  tickMs: number;
  dailyMs: number;
  /** Older than that, reading the list of the store checks again. */
  staleMs: number;
}

const TIMERS: CheckTimers = { tickMs: 10 * 60_000, dailyMs: 24 * 3_600_000, staleMs: 3_600_000 };
/** A second request that soon would learn nothing. */
const SHORTEST_INTERVAL_MS = 10_000;

export interface UpdateChecksOptions {
  github: GitHub | undefined;
  settings: SettingRepository;
  listing: Listing;
  listInstalled: () => CommunityRecord[];
  onChange: () => void;
  onError: (error: unknown) => void;
  timers?: Partial<CheckTimers> | undefined;
}

/** Asks GitHub for the index and for later versions of what is installed. Learns, and never installs. */
export class UpdateChecks {
  readonly #options: UpdateChecksOptions;
  readonly #timers: CheckTimers;
  readonly #releases: Map<string, KnownRelease>;
  #checkedAt: number | null;
  #attemptedAt: number | null = null;
  #running: Promise<void> | undefined;
  #timer: NodeJS.Timeout | undefined;
  #isStopped = false;

  constructor(options: UpdateChecksOptions) {
    this.#options = options;
    this.#timers = { ...TIMERS, ...options.timers };
    const stored = options.settings.get(CHECKS) as Stored | undefined;
    this.#checkedAt = stored?.checkedAt ?? null;
    this.#releases = new Map(Object.entries(stored?.releases ?? {}));
  }

  get checkedAt(): number | null {
    return this.#checkedAt;
  }

  get isRunning(): boolean {
    return this.#running !== undefined;
  }

  /** Whether the server asks by itself, once a day. */
  get isAutomatic(): boolean {
    return this.#options.settings.get(AUTOMATIC) !== false;
  }

  setAutomatic(isAutomatic: boolean): void {
    this.#options.settings.set(AUTOMATIC, isAutomatic);
    this.#options.onChange();
  }

  /** What is known for the repository an integration comes from. */
  of({ id, repository }: Pick<CommunityRecord, 'id' | 'repository'>): KnownRelease | undefined {
    const known = this.#releases.get(id);
    return known && isSameRepository(known.repository, repository) ? known : undefined;
  }

  /** Remembers a release that was read for another reason. */
  note(id: string, repository: string, { version, publishedAt }: Release, etag: string | null): void {
    this.#releases.set(id, { repository, etag, version, publishedAt, error: null });
    this.#save();
  }

  forget(id: string): void {
    if (this.#releases.delete(id)) this.#save();
  }

  start(): void {
    if (!this.#options.github) return;
    this.#timer = setInterval(() => {
      if (this.isAutomatic && this.#options.listInstalled().length > 0 && this.#isDue(this.#timers.dailyMs)) this.run();
    }, this.#timers.tickMs).unref();
  }

  /** Nothing is written any more: the storage may be closed. */
  stop(): void {
    this.#isStopped = true;
    clearInterval(this.#timer);
  }

  /** For whoever reads the list. */
  runIfStale(): void {
    if (this.#isDue(this.#timers.staleMs)) this.run();
  }

  /** Starts a check in the background, unless one is running or has just ended. */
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

  /** Resolves when nothing is being checked. */
  async settled(): Promise<void> {
    await this.#running;
  }

  /** After a failure, not before a while: `attemptedAt` counts too. */
  #isDue(intervalMs: number): boolean {
    return isOlder(this.#checkedAt, intervalMs) && isOlder(this.#attemptedAt, Math.min(intervalMs, this.#timers.staleMs));
  }

  async #check(github: GitHub): Promise<void> {
    const { listing, listInstalled, onChange } = this.#options;
    this.#attemptedAt = Date.now();
    let isComplete: boolean;
    try {
      await listing.refresh();
      if (this.#isStopped) return;
      isComplete = listing.state !== 'unreachable';
      onChange();
      // One after the other: GitHub allows 60 questions an hour, and nobody is waiting.
      for (const record of listInstalled()) {
        if (this.#isStopped) return;
        const error = await this.#checkOne(github, record);
        isComplete &&= error !== 'github_unreachable';
        onChange();
      }
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'rate_limited') throw error;
      isComplete = false;
    }
    this.#attemptedAt = Date.now();
    if (isComplete) this.#checkedAt = this.#attemptedAt;
    this.#save();
  }

  async #checkOne(github: GitHub, record: CommunityRecord): Promise<string | null> {
    const { id, repository } = record;
    const before = this.of(record) ?? { repository, etag: null, version: null, publishedAt: null, error: null };
    let after: KnownRelease;
    try {
      const { value, etag } = await github.readLatestRelease(parseCoordinates(repository)!, before.etag);
      if (value && value.id !== id) throw new ApiError(422, 'id_mismatch', 'Its latest release is another integration');
      after = value
        ? { repository, etag, version: value.version, publishedAt: value.publishedAt, error: null }
        : { ...before, error: null };
    } catch (error) {
      if (!(error instanceof ApiError) || error.code === 'rate_limited') throw error;
      // Without the tag, so that the next check gets a whole answer.
      after = { ...before, etag: null, error: error.code };
    }
    if (this.#isStopped) return after.error;
    // Removed, or installed from elsewhere, while GitHub was answering.
    const isStillThere = this.#options.listInstalled().some((other) => other.id === id && other.repository === repository);
    if (isStillThere) this.#releases.set(id, after);
    return after.error;
  }

  #save(): void {
    if (this.#isStopped) return;
    const stored: Stored = { checkedAt: this.#checkedAt, releases: Object.fromEntries(this.#releases) };
    this.#options.settings.set(CHECKS, stored);
  }
}

/** The clock of a Raspberry Pi may jump: a moment in the future is no moment at all. */
function isOlder(moment: number | null, durationMs: number): boolean {
  if (moment === null) return true;
  const age = Date.now() - moment;
  return age < 0 || age >= durationMs;
}
