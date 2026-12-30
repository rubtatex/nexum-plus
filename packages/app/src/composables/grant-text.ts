import type { Restrictions } from '@nexumplus/core/api-types';
import { useI18n } from 'vue-i18n';
import { useFormat } from './format.ts';

/** Says in a few words how far an account or an access token may go. Nothing when it is not restricted. */
export function useGrantText() {
  const { t } = useI18n();
  const format = useFormat();
  return {
    restrictions: ({ devices, maxSensitivity, ceilings }: Restrictions): string[] => [
      ...(devices === null ? [] : [t('access.deviceCount', devices.length)]),
      ...(maxSensitivity === null
        ? []
        : [t('access.summary', { value: t(`adjust.sensitivities.${maxSensitivity}`).toLocaleLowerCase() })]),
      ...(ceilings.length === 0 ? [] : [t('access.ceilingCount', ceilings.length)]),
    ],
    expiry: (expiresAt: string): string => t('access.expires', { date: format.dateTime(expiresAt) }),
  };
}
