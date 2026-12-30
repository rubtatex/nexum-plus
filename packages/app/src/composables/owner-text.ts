import type { Automation } from '@nexumplus/core/api-types';
import { useI18n } from 'vue-i18n';
import { useSessionStore } from '../stores/session.ts';

/** Says with whose rights an automation acts. */
export function useOwnerText() {
  const { t } = useI18n();
  const session = useSessionStore();
  return ({ userId, name, token }: Automation['owner']): string => {
    if (token !== null) return t('automations.tokenRights', { token, name });
    return userId === session.user?.id ? t('automations.ownRights') : t('automations.rights', { name });
  };
}
