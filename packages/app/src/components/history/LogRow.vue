<script setup lang="ts">
import type { LogLine } from '@nexumplus/core/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useFormat } from '../../composables/format.ts';
import { useLineText } from '../../composables/line-text.ts';
import { useAutomationsStore } from '../../stores/automations.ts';
import { useDevicesStore } from '../../stores/devices.ts';
import AuthorMark from './AuthorMark.vue';

/** One line of the log. It is only drawn again when its line is another object. */
const props = defineProps<{ line: LogLine }>();

const { t } = useI18n();
const format = useFormat();
const devices = useDevicesStore();
const automations = useAutomationsStore();
const { say } = useLineText();

const said = computed(() => say(props.line));
// What is gone has no page any more.
const hasDevice = computed(() => props.line.deviceId !== null && devices.summaries?.has(props.line.deviceId) === true);
const hasAutomation = computed(() => props.line.automationId !== null && automations.infoOf(props.line.automationId) !== undefined);
</script>

<template>
  <li class="line">
    <time :datetime="line.at" class="muted time">{{ format.time(line.at) }}</time>
    <div class="body">
      <div class="main">
        <template v-if="said.automation">
          <router-link v-if="hasAutomation" :to="{ name: 'automation', params: { id: said.automation.id } }" class="name">{{ said.automation.name }}</router-link>
          <span v-else class="name">{{ said.automation.name }}</span>
          <span :class="{ 'text-warning': line.outcome === 'failed' }">{{ said.event }}</span>
        </template>
        <template v-if="said.device">
          <router-link v-if="hasDevice" :to="{ name: 'device', params: { id: said.device.id } }" class="name">{{ said.device.name }}</router-link>
          <span v-else class="name">{{ said.device.name }}</span>
        </template>
        <span v-if="said.capability">{{ said.capability }}</span>
        <span v-if="!said.automation && said.event">{{ said.event }}</span>
        <strong v-if="said.value !== undefined" class="value">{{ said.value }}</strong>
        <span v-if="line.growing" class="growing" role="img" :aria-label="t('automations.running')" :title="t('automations.running')" />
      </div>
      <div v-for="problem in said.problems" :key="problem" class="problem text-warning">{{ problem }}</div>
      <div v-if="said.author || said.details.length > 0" class="muted metas">
        <AuthorMark v-if="said.author" :author="said.author" />
        <span v-for="detail in said.details" :key="detail">{{ detail }}</span>
      </div>
    </div>
  </li>
</template>

<style scoped>
.line {
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding: 10px 14px;
}

.line + .line {
  border-top: 1px solid rgb(var(--v-theme-raised));
}

.time {
  flex: none;
  width: 72px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.body {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.main,
.metas {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 10px;
}

.metas {
  align-items: center;
}

.main > *,
.metas > * {
  min-width: 0;
}

.name {
  color: inherit;
  font-weight: 600;
  text-decoration: none;
}

a.name:hover {
  text-decoration: underline;
}

.value {
  font-variant-numeric: tabular-nums;
}

.problem {
  font-size: 13px;
  font-weight: 600;
}

.growing {
  align-self: center;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: rgb(var(--v-theme-accent));
}
</style>
