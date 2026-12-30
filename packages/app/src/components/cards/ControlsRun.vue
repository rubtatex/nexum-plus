<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { useDevicePanel, type DevicePanel } from '../../composables/device-panel.ts';
import CapabilityGroups from '../device/CapabilityGroups.vue';
import DeviceHeading from './DeviceHeading.vue';

/** Chosen controls of one device, inside a card. Give it a key: the device must not change. */
const props = defineProps<{ device: string; capabilities: readonly string[]; main: boolean }>();
/** For the card to say at its end what became of commands. */
const emit = defineEmits<{ panel: [panel: DevicePanel | undefined] }>();

const panel = useDevicePanel(props.device);
onMounted(() => emit('panel', panel));
onBeforeUnmount(() => emit('panel', undefined));

const chosen = computed(() =>
  props.capabilities.flatMap((key) => panel.description?.capabilities.find((capability) => capability.key === key) ?? []),
);
</script>

<template>
  <div class="run" role="group" :aria-label="panel.name">
    <DeviceHeading :id="device" :name="panel.name" :available="panel.available" :refused="panel.refused" :main="main" />
    <CapabilityGroups :panel="panel" :capabilities="chosen" />
  </div>
</template>

<style scoped>
.run {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
</style>
