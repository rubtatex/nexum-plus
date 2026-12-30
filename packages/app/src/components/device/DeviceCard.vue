<script setup lang="ts">
import type { Device } from '@nexumplus/core/api-types';
import { useDevicePanel } from '../../composables/device-panel.ts';
import { batteryOf } from '../../devices/capabilities.ts';
import AttributeList from './AttributeList.vue';
import CapabilityGroups from './CapabilityGroups.vue';
import DeviceFrame from './DeviceFrame.vue';

/** Any device, drawn from its description alone. Give it a key: the id must not change. */
const props = defineProps<{
  id: string;
  /** The name leads to the page of the device. */
  linked?: boolean;
}>();

const panel = useDevicePanel(props.id);

/** Without the battery, which the frame shows once it has a value. */
function listed({ attributes }: Device) {
  if (!panel.available) return [];
  const battery = batteryOf(attributes);
  const isShown = battery !== undefined && typeof panel.state?.[`attribute.${battery.key}`] === 'number';
  return attributes.filter((attribute) => !isShown || attribute !== battery);
}
</script>

<template>
  <DeviceFrame v-slot="{ description }" :panel="panel" :linked="linked">
    <AttributeList v-if="listed(description).length > 0" :attributes="listed(description)" :state="panel.state" />
    <CapabilityGroups :panel="panel" :capabilities="description.capabilities" />
  </DeviceFrame>
</template>
