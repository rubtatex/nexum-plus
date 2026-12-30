import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import type { InstalledIntegration } from './manifests.ts';

const TranslationsSchema = Type.Record(Type.String(), Type.String());

/** By integration, then by English text. */
export type Translations = Record<string, Record<string, string>>;

/**
 * `translations/<language>.json` next to each manifest: what the integration says in English, and how to
 * say it. Read the first time someone wants the language, and kept until an integration comes, changes or goes.
 */
export class IntegrationTranslations {
  readonly #installed: ReadonlyMap<string, InstalledIntegration>;
  readonly #log: FastifyBaseLogger;
  readonly #languages = new Map<string, Promise<Translations>>();

  constructor(installed: ReadonlyMap<string, InstalledIntegration>, log: FastifyBaseLogger) {
    this.#installed = installed;
    this.#log = log;
  }

  /** `language` must be two lower case letters. Empty when nothing is translated, as for English. */
  get(language: string): Promise<Translations> {
    let translations = this.#languages.get(language);
    if (!translations) {
      translations = this.#read(language);
      this.#languages.set(language, translations);
    }
    return translations;
  }

  /** Call when an integration was installed, updated or removed. */
  forget(): void {
    this.#languages.clear();
  }

  async #read(language: string): Promise<Translations> {
    const found: Translations = {};
    for (const [id, { path }] of this.#installed) {
      const file = join(path, 'translations', `${language}.json`);
      if (!existsSync(file)) continue;
      try {
        const texts: unknown = JSON.parse(await readFile(file, 'utf8'));
        if (!Value.Check(TranslationsSchema, texts)) throw new Error('It must only hold texts');
        found[id] = texts;
      } catch (error) {
        // English remains.
        this.#log.error({ err: error, file }, 'translation ignored');
      }
    }
    return found;
  }
}
