<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AutomationInfo } from '../../automations/list.ts';
import { mainLanes } from '../../automations/timeline.ts';
import { dashboardIcon, icons } from '../../brand/icons.ts';
import { useAutomationRun } from '../../composables/automation-run.ts';
import { useOwnerText } from '../../composables/owner-text.ts';
import { useRuleText } from '../../composables/rule-text.ts';
import { useTimeline } from '../../composables/timeline.ts';
import { useAutomationsStore } from '../../stores/automations.ts';
import RunButtons from './RunButtons.vue';

/** One automation of the list. Its topic is followed by the page while it runs. */
const props = defineProps<{ automation: AutomationInfo }>();

const { t } = useI18n();
const automations = useAutomationsStore();
const ownerText = useOwnerText();
const say = useRuleText();
const run = useAutomationRun(() => props.automation.id);
const timeline = useTimeline(() => props.automation.id);

const owner = computed(() => automations.read.get(props.automation.id)?.owner);
/** In a few words: the page tells the rest. */
const doing = computed(() => {
  if (!props.automation.running) return undefined;
  const lanes = mainLanes(timeline.value?.lanes ?? []);
  const action = lanes[0]?.now;
  if (!action) return undefined;
  const { title, details } = say.shown(action);
  return [title, ...details].join(', ') + (lanes.length > 1 ? ` (+${lanes.length - 1})` : '');
});
</script>

<template>
  <li class="row-card row">
    <router-link :to="{ name: 'automation', params: { id: automation.id } }" class="link">
      <span class="tile"><v-icon :icon="dashboardIcon(automation.icon) ?? (automation.kind === 'script' ? icons.script : icons.automations)" /></span>
      <span class="text">
        <strong>{{ automation.name }}</strong>
        <span class="muted metas">
          <span v-if="automation.running" class="text-accent font-weight-bold">{{ t('automations.running') }}</span>
          <span v-else-if="automation.startRefusal" class="text-warning font-weight-bold">
            {{ t(`automations.refusals.${automation.startRefusal}`) }}
          </span>
          <span v-if="doing" class="doing">{{ doing }}</span>
          <span v-else>{{ t(`automations.kinds.${automation.kind}`) }}</span>
          <span v-if="owner">{{ ownerText(owner) }}</span>
        </span>
      </span>
    </router-link>
    <RunButtons :run="run" :name="automation.name" />
    <v-alert v-if="run.error" type="error" class="error" :text="run.error" />
  </li>
</template>

<style scoped>
.link {
  display: flex;
  flex: 1 1 200px;
  align-items: center;
  gap: 12px;
  min-width: 0;
  min-height: 44px;
  color: inherit;
  text-decoration: none;
}

.link:hover strong {
  text-decoration: underline;
}

.text {
  display: grid;
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.metas {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
}

.error {
  flex-basis: 100%;
}
</style>
