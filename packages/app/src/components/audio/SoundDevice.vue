<script setup lang="ts">
import type { Device } from '@nexumplus/core/api-types';
import { useDevice, useDevicesStore } from '../../stores/devices.ts';
import DeviceOutputs from './DeviceOutputs.vue';

/** Where one device of a list is heard. Give it a key: it follows that device, which someone else may change. */
const props = defineProps<{ device: Device }>();

const devices = useDevicesStore();
useDevice(props.device.id);
</script>

<template>
  <DeviceOutputs :device="device" :label="device.name" :disabled="!devices.isConfigurable(device.id)" />
</template>
