<script setup lang="ts">
import type { DashboardCard } from '@nexumplus/core/api-types';
import { computed } from 'vue';
import { partOf, toRuns } from '../../dashboards/layout.ts';
import CardFrame from './CardFrame.vue';
import ValuesRun from './ValuesRun.vue';

/** Chosen values, of one or several devices. */
const props = defineProps<{ card: Extract<DashboardCard, { type: 'values' }> }>();

const runs = computed(() => toRuns(props.card.items));
</script>

<template>
  <CardFrame :title="card.title">
    <ValuesRun
      v-for="({ device, items }, index) in runs"
      :key="`${index} ${device}`"
      :device="device"
      :attributes="items.map(partOf)"
      :main="runs.length === 1 && !card.title"
    />
  </CardFrame>
</template>
