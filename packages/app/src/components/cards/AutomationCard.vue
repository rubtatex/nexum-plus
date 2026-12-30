<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { mainLanes } from '../../automations/timeline.ts';
import { dashboardIcon, icons } from '../../brand/icons.ts';
import { useAutomationRun } from '../../composables/automation-run.ts';
import { FROZEN } from '../../composables/device-panel.ts';
import { useRuleText } from '../../composables/rule-text.ts';
import { useTimeline } from '../../composables/timeline.ts';
import { automationTopic, useAutomations } from '../../stores/automations.ts';
import { useTopic } from '../../stores/live.ts';
import LaneLine from '../automation/LaneLine.vue';
import RunButtons from '../automation/RunButtons.vue';
import CardFrame from './CardFrame.vue';

/** What an automation is doing, and the way to start or stop it. The id must not change while the component lives. */
const props = defineProps<{ id: string }>();

const { t } = useI18n();
const say = useRuleText();
useAutomations();
useTopic(automationTopic(props.id));

const run = useAutomationRun(() => props.id);
const timeline = useTimeline(() => props.id);
const frozen = inject(FROZEN, ref(false));

const lanes = computed(() => mainLanes(timeline.value?.lanes ?? []).filter(({ now }) => now));
const taken = computed(() => (run.isRunning ? (timeline.value?.taken.length ?? 0) : 0));
const state = computed(() => {
  if (run.isRunning) return t('automations.running');
  if (run.info?.startRefusal) return t(`automations.refusals.${run.info.startRefusal}`);
  const result = timeline.value?.result;
  return result ? t(`automations.results.${result}`) : t('automations.idle');
});
const isWrong = computed(() => !run.isRunning && ((run.info?.startRefusal ?? null) !== null || timeline.value?.result === 'failed'));
</script>

<template>
  <CardFrame v-if="run.info" :label="run.info.name">
    <div class="head">
      <span class="tile">
        <v-icon :icon="dashboardIcon(run.info.icon) ?? (run.info.kind === 'script' ? icons.script : icons.automations)" />
      </span>
      <div class="text">
        <h2 class="name">
          <router-link :to="{ name: 'automation', params: { id } }" class="link">{{ run.info.name }}</router-link>
        </h2>
        <p class="muted metas">
          <span :class="{ 'text-accent font-weight-bold': run.isRunning, 'text-warning font-weight-bold': isWrong }">{{ state }}</span>
          <span v-if="taken > 0" class="text-warning font-weight-bold">{{ t('automations.takenCount', taken) }}</span>
        </p>
      </div>
      <RunButtons :run="run" :name="run.info.name" :frozen="frozen" />
    </div>
    <LaneLine
      v-for="lane in lanes"
      :key="lane.number"
      :lane="lane"
      :ends="run.info.kind === 'rules' && timeline?.lanes.length === 1"
      compact
    />
    <v-alert v-if="!run.isRunning && timeline?.error" type="error">
      {{ say.failure(timeline.error) }}
      <div v-if="timeline.error.place" class="muted">{{ say.place(timeline.error.place) }}</div>
    </v-alert>
    <v-alert v-if="run.error" type="error" :text="run.error" />
  </CardFrame>
</template>

<style scoped>
.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.text {
  flex: 1 1 120px;
  min-width: 0;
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
