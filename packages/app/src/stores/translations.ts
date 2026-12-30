import type { IntegrationTranslations } from '@nexumplus/core/api-types';
import { defineStore } from 'pinia';
import { shallowRef, watch } from 'vue';
import { ApiError } from '../api/client.ts';
import { createTranslator, type Translator } from '../integrations/translate.ts';
import { i18n } from '../plugins/i18n.ts';
import { useLiveStore } from './live.ts';
import { useSessionStore } from './session.ts';

/** What integrations say, in the chosen language. The server writes it in English everywhere else. */
export const useTranslationsStore = defineStore('translations', () => {
  const session = useSessionStore();
  const live = useLiveStore();
  const texts = shallowRef<IntegrationTranslations>({});
  let translators = new Map<string, Translator>();

  function show(next: IntegrationTranslations): void {
    translators = new Map();
    texts.value = next;
  }

  let reading = 0;
  async function load(language: string): Promise<void> {
    const number = (reading += 1);
    if (language === 'en') {
      show({});
      return;
    }
    try {
      const found = await session.api.translations.read(language);
      if (number === reading) show(found);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      // English until the connection comes back.
      if (number === reading) show({});
    }
  }

  // Integrations may have been updated while the server was away.
  watch(
    [i18n.global.locale, () => session.can('devices.view'), () => live.connected],
    ([language, allowed, connected], [before, wasAllowed]) => {
      if (allowed && (connected || language !== before || !wasAllowed)) void load(language);
    },
    { immediate: true },
  );

  function of(integration: string): Translator {
    // Read first, so that whoever calls follows the language.
    const known = texts.value[integration];
    let translator = translators.get(integration);
    if (!translator) translators.set(integration, (translator = createTranslator(known)));
    return translator;
  }

  /** An integration was installed, updated or removed. */
  function reload(): void {
    if (session.can('devices.view')) void load(i18n.global.locale.value);
  }

  return { of, reload };
});
