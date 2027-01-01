import { NETWORK_NAME_PATTERN, PASSWORD_MIN_LENGTH, USERNAME_PATTERN } from '@nexumplus/core/api-limits';
import { useI18n } from 'vue-i18n';

type Rule = (value: string) => true | string;

/** Form validation. The server checks again: this only gives an early explanation. */
export function useRules() {
  const { t } = useI18n();
  const username = new RegExp(USERNAME_PATTERN);
  const networkName = new RegExp(NETWORK_NAME_PATTERN);
  return {
    required: ((value) => value.trim() !== '' || t('rules.required')) satisfies Rule,
    /** For a list, which gives null while nothing is chosen. */
    chosen: (value: unknown): true | string => (value !== null && value !== undefined) || t('rules.required'),
    username: ((value) => (value.length >= 2 && username.test(value)) || t('rules.username')) satisfies Rule,
    networkName: ((value) => networkName.test(value) || t('rules.networkName')) satisfies Rule,
    newPassword: ((value) =>
      value.length >= PASSWORD_MIN_LENGTH || t('rules.password', { count: PASSWORD_MIN_LENGTH })) satisfies Rule,
    sameAs: (other: () => string): Rule => (value) => value === other() || t('rules.mismatch'),
  };
}
