import { grantUnload } from '../composables/unload.ts';

/** The page itself, as the browser loaded it. */
export const page = {
  reload(): void {
    location.reload();
  },

  /** For whoever is leaving the present page, and was asked if something would be lost. */
  open(path: string): void {
    grantUnload();
    location.assign(path);
  },

  /**
   * Whether the server now has another interface than this one: the entry script, named by its content, is not the same.
   * Browsers do not tell a missing file from a server that does not answer. False when that is not known.
   */
  async isReplaced(): Promise<boolean> {
    const own = entryOf(document);
    if (own === null) return false;
    try {
      const answer = await fetch('/', { cache: 'no-store' });
      if (!answer.ok) return false;
      const theirs = entryOf(new DOMParser().parseFromString(await answer.text(), 'text/html'));
      return theirs !== null && theirs !== own;
    } catch {
      return false;
    }
  },
};

const entryOf = (from: Document): string | null => from.querySelector('script[type="module"][src]')?.getAttribute('src') ?? null;
