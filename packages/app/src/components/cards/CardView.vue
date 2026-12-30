<script setup lang="ts">
import type { DashboardCard } from '@nexumplus/core/api-types';
import type { CardContext } from '@nexumplus/sdk/card';
import { computed, defineAsyncComponent } from 'vue';
import { useDevicesStore } from '../../stores/devices.ts';
import DeviceCard from '../device/DeviceCard.vue';
import BlocksCard from './BlocksCard.vue';
import ControlsCard from './ControlsCard.vue';
import CustomCard from './CustomCard.vue';
import ValuesCard from './ValuesCard.vue';

/** One card of a dashboard. What is missing must have been taken out before. */
const props = defineProps<{ card: DashboardCard }>();

// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- ESLint cannot see the type of .vue files
const AutomationCard = defineAsyncComponent(() => import('./AutomationCard.vue'));

/** Whatever JSON it is: the card checks it. */
type Config = CardContext['config'] | undefined;

const devices = useDevicesStore();
/** The one of the integration, as its device now describes it. */
const brought = computed(() => {
  const { card } = props;
  if (card.type !== 'integration') return undefined;
  return devices.descriptions.get(card.device)?.cards.find(({ key }) => key === card.card);
});
</script>

<template>
  <DeviceCard v-if="card.type === 'device'" :id="card.device" :key="card.device" linked />
  <ControlsCard v-else-if="card.type === 'controls'" :card="card" />
  <ValuesCard v-else-if="card.type === 'values'" :card="card" />
  <AutomationCard v-else-if="card.type === 'automation'" :id="card.automation" :key="card.automation" />
  <BlocksCard v-else-if="card.type === 'integration' && brought?.type === 'blocks'" :id="card.device" :card="brought" />
  <CustomCard
    v-else-if="card.type === 'integration' && brought?.type === 'custom'"
    :id="card.device"
    :key="brought.module"
    :module="brought.module"
    :config="card.config as Config"
  />
</template>
