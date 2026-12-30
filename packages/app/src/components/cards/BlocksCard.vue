<script setup lang="ts">
import type { Device } from '@nexumplus/core/api-types';
import { visibleBlocks, type BlockCard } from '../../cards/blocks.ts';
import { useDevicePanel } from '../../composables/device-panel.ts';
import { isRelevant } from '../../devices/capabilities.ts';
import DeviceFrame from '../device/DeviceFrame.vue';
import CardLeaf from './CardLeaf.vue';

/** A card an integration made of blocks: they only arrange what the device card holds. */
const props = defineProps<{ id: string; card: BlockCard }>();

const panel = useDevicePanel(props.id);

function blocksOf({ capabilities }: Device) {
  return visibleBlocks(props.card.blocks, (key) => {
    const capability = capabilities.find((other) => other.key === key);
    return capability !== undefined && isRelevant(capability, panel.state);
  });
}
</script>

<template>
  <DeviceFrame v-slot="{ description }" :panel="panel" linked>
    <template v-for="(block, index) in blocksOf(description)" :key="index">
      <div v-if="block.type === 'group'" class="group">
        <h3 v-if="block.title" class="muted title">{{ block.title }}</h3>
        <CardLeaf v-for="(leaf, inner) in block.blocks" :key="inner" :block="leaf" :panel="panel" />
      </div>
      <CardLeaf v-else :block="block" :panel="panel" />
    </template>
  </DeviceFrame>
</template>

<style scoped>
.group {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.title {
  margin: 0;
  font-weight: 400;
}
</style>
