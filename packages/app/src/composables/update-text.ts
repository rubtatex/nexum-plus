import type { UpdateOutcome } from '@nexumplus/core/api-types';
import { useI18n } from 'vue-i18n';
import type { ApiError } from '../api/client.ts';
import type { UpdateStatus } from '../update/status.ts';
import { useErrorText } from './action.ts';
import { useFormat } from './format.ts';

/** Says what went wrong with a change of version of the server. Some codes mean something else for the store or for a device. */
export function useUpdateErrorText() {
  const { t, te } = useI18n();
  const format = useFormat();
  const errorText = useErrorText();
  return (error: Pick<ApiError, 'code' | 'message'> & Partial<Pick<ApiError, 'version'>>, status?: UpdateStatus): string => {
    const { code, message, version } = error;
    if (code === 'rate_limited' && status?.rateLimitedUntil) return t('store.waitUntil', { time: format.hour(status.rateLimitedUntil) });
    if (code === 'too_old' && version !== undefined) return t('update.first', { version });
    return te(`update.errors.${code}`) ? t(`update.errors.${code}`) : errorText({ code, message, refusal: undefined });
  };
}

/** Says what became of a change of version: why, which version runs, and the state of the data. */
export function useOutcomeText() {
  const { t, te } = useI18n();

  function causeOf({ result, reason, to }: UpdateOutcome): string {
    // The version in use could not be started, without any change having been asked.
    if (result === 'replaced' && to === null) return t('update.causes.damaged');
    return t(reason !== null && te(`update.causes.${reason}`) ? `update.causes.${reason}` : 'update.causes.other', { version: to ?? '' });
  }

  return (outcome: UpdateOutcome): string => {
    const { result, from, to, data } = outcome;
    if (result === 'done') return t('update.outcome.done', { version: to ?? '' });
    return [causeOf(outcome), t(`update.outcome.${result}`, { version: from }), t(`update.dataStates.${data}`)].join(' ');
  };
}
