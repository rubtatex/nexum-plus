<script setup lang="ts">
import { computed } from 'vue';
import { useDevice } from '../../stores/devices.ts';
import AttributeList from '../device/AttributeList.vue';
import DeviceHeading from './DeviceHeading.vue';

/** Chosen values of one device, inside a card. Give it a key: the device must not change. */
const props = defineProps<{ device: string; attributes: readonly string[]; main: boolean }>();

const { state, description } = useDevice(props.device);
const available = computed(() => state.value?.available === true);
const chosen = computed(() =>
  props.attributes.flatMap((key) => description.value?.attributes.find((attribute) => attribute.key === key) ?? []),
);
</script>

<template>
  <div class="run">
    <DeviceHeading
      :id="device"
      :name="String(state?.name ?? description?.name ?? '')"
      :available="available"
      :main="main"
    />
    <AttributeList v-if="available" :attributes="chosen" :state="state" />
  </div>
</template>

<style scoped>
.run {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
</style>
