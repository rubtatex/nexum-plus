<script setup lang="ts">
import type { Capability } from '@nexumplus/core/api-types';
import { computed } from 'vue';
import type { LeafBlock } from '../../cards/blocks.ts';
import type { DevicePanel } from '../../composables/device-panel.ts';
import AttributeList from '../device/AttributeList.vue';
import CapabilityControl from '../device/CapabilityControl.vue';

/** One block of a card. */
const props = defineProps<{ block: LeafBlock; panel: DevicePanel }>();

function pick<Item extends { key: string }>(items: readonly Item[] | undefined, keys: readonly string[]): Item[] {
  return keys.flatMap((key) => items?.find((item) => item.key === key) ?? []);
}
const capabilities = computed<Capability[]>(() =>
  props.block.type === 'capabilities' ? pick(props.panel.description?.capabilities, props.block.capabilities) : [],
);
const attributes = computed(() =>
  props.block.type === 'attributes' ? pick(props.panel.description?.attributes, props.block.attributes) : [],
);
</script>

<template>
  <div v-if="block.type === 'capabilities'" :class="block.layout ?? 'column'">
    <div
      v-for="capability in capabilities"
      :key="`${capability.key} ${panel.description?.revision}`"
      class="cell"
      :class="`cell--${capability.kind}`"
    >
      <CapabilityControl :capability="capability" :panel="panel" />
    </div>
  </div>
  <AttributeList v-else-if="block.type === 'attributes'" :attributes="attributes" :state="panel.state" />
  <h3 v-else-if="block.type === 'heading'" class="heading">{{ block.text }}</h3>
  <p v-else class="text">{{ block.text }}</p>
</template>

<style scoped>
.column {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: center;
  gap: 16px;
}

.cell {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.row .cell {
  flex: 1 1 140px;
}

.cell--level {
  align-items: center;
}

/* A slider between two buttons: any narrower and there is nothing left to slide. */
.row .cell--position,
.row .cell--number {
  flex-basis: 220px;
}

/* A level has its own width: two fit side by side in the narrowest card. */
.row .cell--level {
  flex: 0 0 auto;
}

.heading {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
}

.text {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
