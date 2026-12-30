import { createI18n } from 'vue-i18n';
import { readPreference, writePreference } from '../composables/preferences.ts';
import type { Messages } from '../locales/en.ts';

const loaders = {
  en: () => import('../locales/en.ts'),
  fr: () => import('../locales/fr.ts'),
  de: () => import('../locales/de.ts'),
} satisfies Record<string, () => Promise<{ default: Messages }>>;

export type Language = keyof typeof loaders;

export const LANGUAGES: readonly { code: Language; name: string }[] = [
  { code: 'en', name: 'English' },
  { code: 'fr', name: 'Français' },
  { code: 'de', name: 'Deutsch' },
];

export const i18n = createI18n({
  legacy: false,
  locale: 'en',
  // Every language is complete (checked by the compiler), so there is nothing to fall back to.
  fallbackLocale: false,
  messages: {},
});

function isLanguage(value: string | null | undefined): value is Language {
  return LANGUAGES.some(({ code }) => code === value);
}

export function preferredLanguage(): Language {
  const saved = readPreference('language');
  if (isLanguage(saved)) return saved;
  return navigator.languages.map((tag) => tag.slice(0, 2).toLowerCase()).find(isLanguage) ?? 'en';
}

/** Loads the messages if needed, then switches. */
export async function applyLanguage(language: Language): Promise<void> {
  if (!i18n.global.availableLocales.includes(language)) {
    i18n.global.setLocaleMessage(language, (await loaders[language]()).default);
  }
  i18n.global.locale.value = language;
  document.documentElement.lang = language;
}

export async function chooseLanguage(language: Language): Promise<void> {
  await applyLanguage(language);
  writePreference('language', language);
}
