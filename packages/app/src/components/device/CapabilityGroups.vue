<script setup lang="ts">
import type { Capability } from '@nexumplus/core/api-types';
import { computed } from 'vue';
import type { DevicePanel } from '../../composables/device-panel.ts';
import { groupCapabilities, isRelevant } from '../../devices/capabilities.ts';
import CapabilityControl from './CapabilityControl.vue';

/** Controls of one device, laid out by group and kind. Those with no effect at the moment are left out. */
const props = defineProps<{ panel: DevicePanel; capabilities: readonly Capability[] }>();

const groups = computed(() =>
  groupCapabilities(props.capabilities.filter((capability) => isRelevant(capability, props.panel.state))),
);
</script>

<template>
  <div v-for="(group, index) in groups" :key="group.name ?? `#${index}`" class="group">
    <h3 v-if="group.name" class="muted group__name">{{ group.name }}</h3>
    <div v-for="row in group.rows" :key="row.capabilities[0]?.key" :class="row.layout">
      <!-- A new description may give the same key another kind or range. -->
      <CapabilityControl
        v-for="capability in row.capabilities"
        :key="`${capability.key} ${panel.description?.revision}`"
        :capability="capability"
        :panel="panel"
      />
    </div>
  </div>
</template>

<style scoped>
.group {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.group__name {
  margin: 0;
  font-weight: 400;
}

.levels {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 16px;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.single {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
</style>
