import { useI18n } from 'vue-i18n';
import { useTranslationsStore } from '../stores/translations.ts';

/**
 * Says why an integration failed: in its own words when it translates them, otherwise in those of the
 * interface for what can happen to any port or link, and as it came as a last resort.
 */
export function useIntegrationErrorText() {
  const { t, te } = useI18n();
  const translations = useTranslationsStore();
  return (integration: string, { code, message }: { code: string | null; message: string }): string => {
    const translator = translations.of(integration);
    if (translator.has(message)) return translator.text(message);
    return code !== null && te(`linkErrors.${code}`) ? t(`linkErrors.${code}`) : message;
  };
}
