import type { Role } from '@nexumplus/core/api-types';
import { useI18n } from 'vue-i18n';

/** Names the preset roles in the chosen language, and any other as the server does. */
export function useRoleName() {
  const { t, te } = useI18n();
  return (id: Role['id'], name = id): string => (te(`roles.${id}`) ? t(`roles.${id}`) : name);
}
