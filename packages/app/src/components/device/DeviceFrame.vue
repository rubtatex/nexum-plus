<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useAction } from '../../composables/action.ts';
import type { DevicePanel } from '../../composables/device-panel.ts';
import { useFormat } from '../../composables/format.ts';
import { batteryOf, shapeOf } from '../../devices/capabilities.ts';
import { useIntegrationsStore } from '../../stores/integrations.ts';
import { useSessionStore } from '../../stores/session.ts';
import CardFrame from '../cards/CardFrame.vue';
import AvailabilityMark from './AvailabilityMark.vue';
import DeviceNotes from './DeviceNotes.vue';
import RefusalMark from './RefusalMark.vue';

/** What surrounds every card of one device: who it is, how it is, and what became of commands. */
const props = defineProps<{
  panel: DevicePanel;
  /** The name leads to the page of the device. */
  linked?: boolean;
}>();

const { t } = useI18n();
const format = useFormat();
const session = useSessionStore();
const integrations = useIntegrationsStore();

const description = computed(() => props.panel.description);
const battery = computed(() => {
  const attribute = batteryOf(description.value?.attributes ?? []);
  const value = attribute && props.panel.state?.[`attribute.${attribute.key}`];
  if (!attribute || typeof value !== 'number') return undefined;
  const { min = 0, max = 100, unit } = attribute;
  const charge = (value - min) / (max - min);
  const icon = charge > 0.75 ? icons.batteryFull : charge > 0.3 ? icons.batteryHalf : icons.batteryLow;
  return { name: attribute.name, icon, text: format.quantity(value, unit) };
});
const model = computed(() => {
  const { manufacturer, model: reference } = description.value?.info ?? {};
  return [manufacturer, reference].filter(Boolean).join(' ');
});

const { busy, error, run } = useAction();
const reconnect = () =>
  run(async () => {
    if (description.value) await integrations.reloadEntry(description.value.entry);
  });
</script>

<template>
  <CardFrame v-if="description" :label="panel.name" :off="!panel.available">
    <div class="head">
      <div class="tile" :class="{ 'tile--off': !panel.available }"><v-icon :icon="icons[shapeOf(description)]" /></div>
      <div class="head__text">
        <h2 class="name">
          <router-link v-if="linked" :to="{ name: 'device', params: { id: panel.id } }" class="link">
            {{ panel.name }}
          </router-link>
          <template v-else>{{ panel.name }}</template>
        </h2>
        <p class="muted metas">
          <span v-if="model">{{ model }}</span>
          <span v-if="battery" class="with-icon" :title="battery.name">
            <v-icon :icon="battery.icon" size="14" :aria-label="battery.name" />{{ battery.text }}
          </span>
          <RefusalMark v-if="panel.refused" :refusal="panel.refused" />
        </p>
      </div>
      <AvailabilityMark :available="panel.available" />
    </div>

    <template v-if="!panel.available && session.can('integrations.manage') && panel.refused !== 'device_not_allowed'">
      <v-btn :prepend-icon="icons.reload" :loading="busy" @click="reconnect">{{ t('common.retry') }}</v-btn>
      <v-alert v-if="error" type="error" :text="error" />
    </template>

    <slot :description="description" />

    <DeviceNotes :panel="panel" />
  </CardFrame>
</template>

<style scoped>
.head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.head__text {
  flex: 1;
  min-width: 0;
}

.tile--off {
  color: rgb(var(--v-theme-muted));
}

.name {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  line-height: 1.25;
  overflow-wrap: anywhere;
}

.link {
  color: inherit;
  text-decoration: none;
}

.link:hover {
  text-decoration: underline;
}

.metas {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
  margin: 2px 0 0;
}
</style>
