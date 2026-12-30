<script setup lang="ts">
import type { DashboardCard } from '@nexumplus/core/api-types';
import { computed, shallowReactive } from 'vue';
import type { DevicePanel } from '../../composables/device-panel.ts';
import { partOf, toRuns } from '../../dashboards/layout.ts';
import DeviceNotes from '../device/DeviceNotes.vue';
import CardFrame from './CardFrame.vue';
import ControlsRun from './ControlsRun.vue';

/** Chosen controls, of one or several devices. */
const props = defineProps<{ card: Extract<DashboardCard, { type: 'controls' }> }>();

const runs = computed(() =>
  toRuns(props.card.items).map(({ device, items }, index) => ({
    key: `${index} ${device}`,
    device,
    capabilities: items.map(partOf),
  })),
);
const isSingle = computed(() => runs.value.length === 1);

const panels = shallowReactive(new Map<string, DevicePanel>());
function keep(key: string, panel: DevicePanel | undefined): void {
  if (panel) panels.set(key, panel);
  else panels.delete(key);
}
const isOff = computed(() => isSingle.value && panels.get(runs.value[0]!.key)?.available === false);
</script>

<template>
  <CardFrame :title="card.title" :off="isOff">
    <ControlsRun
      v-for="{ key, device, capabilities } in runs"
      :key="key"
      :device="device"
      :capabilities="capabilities"
      :main="isSingle && !card.title"
      @panel="(panel) => keep(key, panel)"
    />
    <template v-for="{ key, capabilities } in runs" :key="key">
      <DeviceNotes v-if="panels.has(key)" :panel="panels.get(key)!" :capabilities="capabilities" :named="!isSingle" />
    </template>
  </CardFrame>
</template>
