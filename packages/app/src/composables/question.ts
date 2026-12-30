import type { Capability, Scalar } from '@nexumplus/core/api-types';
import { useI18n } from 'vue-i18n';
import { decimalsOf, isNumeric } from '../devices/capabilities.ts';
import { useFormat } from './format.ts';

/** Says a value of a capability as its device does. */
export function useCapabilityValue() {
  const { t } = useI18n();
  const format = useFormat();
  return (capability: Capability, value: Scalar): string => {
    if (value === null) return '–';
    if (typeof value === 'boolean') return value ? t('device.on') : t('device.off');
    if (capability.kind === 'choice') {
      return capability.options.find((option) => option.value === value)?.label ?? String(value);
    }
    return isNumeric(capability) ? format.quantity(Number(value), capability.unit, decimalsOf(capability)) : String(value);
  };
}

/** How to ask before a command on something critical. */
export function useQuestion() {
  const { t } = useI18n();
  const describe = useCapabilityValue();

  return (capability: Capability, value: Scalar): { title: string; button: string } => {
    const { kind, name } = capability;
    if (kind === 'action') return { title: t('device.confirmAction', { name }), button: name };
    if (kind === 'toggle') {
      return value === true
        ? { title: t('device.confirmOn', { name }), button: t('device.turnOn') }
        : { title: t('device.confirmOff', { name }), button: t('device.turnOff') };
    }
    return { title: t('device.confirmValue', { name, value: describe(capability, value) }), button: t('device.apply') };
  };
}
