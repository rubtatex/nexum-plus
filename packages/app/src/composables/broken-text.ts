import type { StoreIntegration } from '@nexumplus/core/api-types';
import { useI18n } from 'vue-i18n';

/** Says why what is installed cannot be used. */
export function useBrokenText() {
  const { t, te } = useI18n();
  return ({ code, message }: NonNullable<StoreIntegration['broken']>): string => {
    const key = `store.broken.${code}`;
    return te(key) ? t(key) : t('store.brokenOther', { message });
  };
}
