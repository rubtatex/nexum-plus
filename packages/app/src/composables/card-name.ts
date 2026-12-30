import type { DashboardCard } from '@nexumplus/core/api-types';
import { useI18n } from 'vue-i18n';
import { partOf, type CardItem } from '../dashboards/layout.ts';
import { useAutomationsStore } from '../stores/automations.ts';
import { useDevicesStore } from '../stores/devices.ts';

/** Names cards and what they show, for whoever arranges them. An id is all that is left of what is gone. */
export function useCardName() {
  const { t } = useI18n();
  const devices = useDevicesStore();
  const automations = useAutomationsStore();

  const device = (id: string): string => devices.summaries?.get(id)?.name ?? id;

  function part(item: CardItem): string {
    const description = devices.descriptions.get(item.device);
    if (!('capability' in item)) return description?.attributes.find(({ key }) => key === item.attribute)?.name ?? partOf(item);
    const capability = description?.capabilities.find(({ key }) => key === item.capability);
    if (!capability) return partOf(item);
    return capability.group ? `${capability.group}, ${capability.name}` : capability.name;
  }

  function card(shown: DashboardCard): string {
    switch (shown.type) {
      case 'device':
        return device(shown.device);
      case 'automation':
        return automations.nameOf(shown.automation);
      case 'controls':
      case 'values':
        return shown.title ?? t(`dashboards.kinds.${shown.type}`);
      case 'integration': {
        const brought = devices.descriptions.get(shown.device)?.cards.find(({ key }) => key === shown.card);
        return `${device(shown.device)}, ${brought?.name ?? shown.card}`;
      }
    }
  }

  return { device, part, card };
}
