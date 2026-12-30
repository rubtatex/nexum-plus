import { useI18n } from 'vue-i18n';
import type { CeilingSource } from '../devices/access.ts';
import { decimalsOf, type NumericCapability } from '../devices/capabilities.ts';
import { useFormat } from './format.ts';

/** The name of a capability, with its ceiling and whose it is when that is lower than its range. */
export function useLimitCaption() {
  const { t } = useI18n();
  const format = useFormat();
  return (capability: NumericCapability, max: number, from: CeilingSource): string => {
    const { name } = capability;
    if (max >= capability.max) return name;
    return t(`device.limitedBy.${from}`, { name, limit: format.quantity(max, undefined, decimalsOf(capability)) });
  };
}
