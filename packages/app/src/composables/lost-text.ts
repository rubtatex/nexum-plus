import type { ReturnPreview } from '@nexumplus/core/api-types';
import { useI18n } from 'vue-i18n';

type Lost = ReturnPreview['lost'][number];

/** Removed since, these are not only there again: they open the door again. */
const OPENS: ReadonlySet<Lost['kind']> = new Set(['accounts', 'tokens']);

/** Says what a return to the previous version changes, kind by kind. */
export function useLostText() {
  const { t } = useI18n();

  function linesOf({ kind, counts, names }: Lost): string[] {
    return (['added', 'changed', 'removed'] as const).flatMap((change) => {
      const number = counts[change];
      if (number === 0) return [];
      const count = t(`update.lost.${change === 'removed' && OPENS.has(kind) ? 'valid' : change}`, number);
      const known = names?.[change] ?? [];
      if (known.length === 0) return [count];
      // The server gives a hundred names at most.
      return [t('update.named', { count, names: known.join(', ') + (known.length < number ? '…' : '') })];
    });
  }

  return ({ lost, settingsChanged, history }: ReturnPreview): { label: string; value: string | string[] }[] => [
    ...lost.map((one) => ({ label: t(`update.kinds.${one.kind}`), value: linesOf(one) })),
    ...(settingsChanged ? [{ label: t('update.settings'), value: t('update.asBefore') }] : []),
    { label: t('history.settings'), value: t(`update.histories.${history}`) },
  ];
}
