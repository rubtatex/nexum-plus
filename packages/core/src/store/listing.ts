import { ApiError } from '../api/errors.ts';
import type { SettingRepository } from '../storage/storage.ts';
import type { GitHub } from './github.ts';
import { parseIndex, type IndexEntry } from './index-file.ts';
import { isSameRepository } from './repository.ts';

const KEY = 'store-index';

/**
 * - `unread`: not asked for since the server started;
 * - `ok`: the entries are those of `readAt`, checked at `checkedAt`;
 * - `unreachable`, `invalid`, `unsupported` (written for a later server): the entries are those of the last good reading.
 */
export const INDEX_STATES = ['unread', 'ok', 'unreachable', 'invalid', 'unsupported'] as const;
export type IndexState = (typeof INDEX_STATES)[number];

interface Stored {
  /** Which index it is: another one may be configured since. */
  source: string;
  text: string;
  etag: string | null;
  readAt: number;
}

/** The list of community integrations, as last read. It is stored, so that it is still there without the internet. */
export class Listing {
  readonly #github: GitHub | undefined;
  readonly #settings: SettingRepository;
  readonly #source: string;
  #stored: Stored | undefined;
  #state: IndexState = 'unread';
  #entries: IndexEntry[] = [];
  #ignored = 0;

  constructor(github: GitHub | undefined, settings: SettingRepository, source: string) {
    this.#github = github;
    this.#settings = settings;
    this.#source = source;
    const stored = settings.get(KEY) as Stored | undefined;
    if (stored?.source === source && typeof stored.text === 'string' && this.#use(stored.text)) this.#stored = stored;
  }

  get state(): IndexState {
    return this.#state;
  }

  /** Of the last successful reading. */
  get readAt(): number | null {
    return this.#stored?.readAt ?? null;
  }

  /** `owner/name/branch/file.json` */
  get source(): string {
    return this.#source;
  }

  /** How many entries could not be used. */
  get ignored(): number {
    return this.#ignored;
  }

  get entries(): readonly IndexEntry[] {
    return this.#entries;
  }

  find(id: string): IndexEntry | undefined {
    return this.#entries.find((entry) => entry.id === id);
  }

  findByRepository(repository: string): IndexEntry | undefined {
    return this.#entries.find((entry) => isSameRepository(entry.repository, repository));
  }

  /** Reads it again. Throws only when GitHub asks to wait: nothing else can be asked either. */
  async refresh(): Promise<void> {
    if (!this.#github) return;
    try {
      const { value, etag } = await this.#github.readIndex(this.#stored?.etag ?? null);
      if (value === undefined) this.#stored = { ...this.#stored!, readAt: Date.now() };
      else if (this.#use(value)) this.#stored = { source: this.#source, text: value, etag, readAt: Date.now() };
      else return;
      this.#state = 'ok';
      this.#settings.set(KEY, this.#stored);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.code === 'rate_limited') throw error;
      this.#state = error.code === 'too_large' ? 'invalid' : 'unreachable';
    }
  }

  /** Before relying on it. Does without news when there are none to be had. */
  async refreshIfOlderThan(ageMs: number): Promise<void> {
    const age = Date.now() - (this.readAt ?? Number.NEGATIVE_INFINITY);
    if (this.#state === 'ok' && age >= 0 && age < ageMs) return;
    await this.refresh().catch((error: unknown) => {
      if (!(error instanceof ApiError)) throw error;
    });
  }

  /** False when it cannot be read: what there was stays. */
  #use(text: string): boolean {
    const parsed = parseIndex(text);
    if (parsed.state !== 'ok') {
      this.#state = parsed.state;
      return false;
    }
    this.#entries = parsed.entries;
    this.#ignored = parsed.ignored;
    return true;
  }
}
