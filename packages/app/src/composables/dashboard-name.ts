import { useI18n } from 'vue-i18n';

/** Names a dashboard. The first one is Home, in the chosen language, until someone names it. */
export function useDashboardName() {
  const { t } = useI18n();
  return (dashboard: { name: string | null } | undefined): string => dashboard?.name ?? t('nav.home');
}
