<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { mayGiveBack } from '../automations/list.ts';
import { dashboardIcon, icons } from '../brand/icons.ts';
import LaneLine from '../components/automation/LaneLine.vue';
import RunButtons from '../components/automation/RunButtons.vue';
import TakenList from '../components/automation/TakenList.vue';
import CardFrame from '../components/cards/CardFrame.vue';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import MoreMenu from '../components/MoreMenu.vue';
import { useErrorText } from '../composables/action.ts';
import { useAutomationRun } from '../composables/automation-run.ts';
import { useFormat } from '../composables/format.ts';
import { useOwnerText } from '../composables/owner-text.ts';
import { useRuleText } from '../composables/rule-text.ts';
import { useTimeline } from '../composables/timeline.ts';
import { automationTopic, useAutomations } from '../stores/automations.ts';
import { useBlueprints } from '../stores/blueprints.ts';
import { useTopics } from '../stores/live.ts';
import { useSessionStore } from '../stores/session.ts';

const props = defineProps<{ id: string }>();

// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- ESLint cannot see the type of .vue files
const AutomationDialog = defineAsyncComponent(() => import('../components/automation/AutomationDialog.vue'));

// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- ESLint cannot see the type of .vue files
const AutomationRuns = defineAsyncComponent(() => import('../components/history/AutomationRuns.vue'));

const { t } = useI18n();
const router = useRouter();
const session = useSessionStore();
const { api } = session;
const format = useFormat();
const errorText = useErrorText();
const ownerText = useOwnerText();
const say = useRuleText();
const automations = useAutomations();
const blueprints = useBlueprints();
useTopics(() => [automationTopic(props.id)]);

const info = computed(() => automations.infoOf(props.id));
const automation = computed(() => automations.read.get(props.id));
const isGone = computed(() => automations.list !== undefined && info.value === undefined);
const run = useAutomationRun(() => props.id);
const timeline = useTimeline(() => props.id);

const lanes = computed(() => timeline.value?.lanes.filter(({ now, next }) => now ?? next) ?? []);

const state = computed(() => {
  if (timeline.value?.running ?? info.value?.running) return t('automations.running');
  const result = timeline.value?.result;
  return result ? t(`automations.results.${result}`) : t('automations.idle');
});
const origin = computed(() => {
  const { startedBy, startedByName, startedAt } = timeline.value ?? {};
  if (!startedBy || !startedAt) return undefined;
  const index = /^\/triggers\/(\d+)$/.exec(startedByName ?? '')?.[1];
  const name = index === undefined ? (startedByName ?? '') : t('automations.triggerNumber', { number: Number(index) + 1 });
  return `${format.dateTime(startedAt)}, ${t(`automations.startedBy.${startedBy as 'user' | 'trigger' | 'automation'}`, { name })}`;
});

const isDescribing = ref(false);
const wasDescribing = ref(false);
function describe(): void {
  wasDescribing.value = isDescribing.value = true;
}
const isDetaching = ref(false);
async function detach(): Promise<void> {
  automations.accept(await api.automations.detach(props.id, automation.value!.revision));
  void blueprints.load();
}
const isDeleting = ref(false);
async function remove(): Promise<void> {
  await api.automations.delete(props.id);
  await router.push({ name: 'automations' });
}
</script>

<template>
  <Teleport to="#page-options" defer>
    <MoreMenu v-if="info && automations.mayManage" :label="t('automations.actions', { name: info.name })" plain>
      <v-list-item :prepend-icon="icons.edit" :title="t('common.edit')" :to="{ name: 'automation-edit', params: { id } }" />
      <v-list-item :prepend-icon="icons.settings" :title="t('automations.settings')" @click="describe" />
      <v-list-item
        :prepend-icon="icons.copy"
        :title="t('automations.copy')"
        :to="{ name: 'automation-new', query: { from: id, kind: info.kind } }"
      />
      <v-list-item v-if="automation?.blueprints.length" :prepend-icon="icons.detach" :title="t('blueprints.detach')" @click="isDetaching = true" />
      <v-list-item :prepend-icon="icons.delete" :title="t('common.delete')" @click="isDeleting = true" />
    </MoreMenu>
  </Teleport>

  <p v-if="isGone" class="ma-0 text-secondary">{{ t('errors.unknown_automation') }}</p>
  <div v-else-if="info" class="page">
    <CardFrame :label="info.name">
      <div class="head">
        <span class="tile"><v-icon :icon="dashboardIcon(info.icon) ?? (info.kind === 'script' ? icons.script : icons.automations)" /></span>
        <div class="text">
          <strong :class="{ 'text-accent': info.running, 'text-warning': !info.running && timeline?.result === 'failed' }">{{ state }}</strong>
          <div class="muted metas">
            <span v-if="origin">{{ origin }}</span>
            <span>{{ t(`automations.kinds.${info.kind}`) }}</span>
            <template v-if="automations.mayManage">
              <router-link v-for="blueprint in automation?.blueprints" :key="blueprint" :to="{ name: 'blueprint', params: { id: blueprint } }" class="blueprint">
                {{ blueprints.nameOf(blueprint) }}
              </router-link>
            </template>
            <span v-if="automation">{{ ownerText(automation.owner) }}</span>
            <span v-if="info.startRefusal" class="text-warning font-weight-bold">{{ t(`automations.refusals.${info.startRefusal}`) }}</span>
          </div>
        </div>
        <RunButtons :run="run" :name="info.name" />
      </div>
      <v-alert v-if="run.error" type="error" :text="run.error" />

      <div v-if="lanes.length > 0" class="lanes" :role="lanes.length > 1 ? 'group' : undefined" :aria-label="lanes.length > 1 ? t('automations.lanes') : undefined">
        <LaneLine v-for="lane in lanes" :key="lane.number" :lane="lane" :ends="info.kind === 'rules' && lanes.length === 1" />
      </div>
      <p v-if="timeline?.running && timeline.drawn.length > 0" class="muted with-icon ma-0">
        <v-icon :icon="icons.draw" size="14" />{{ t('automations.draws', { values: timeline.drawn.map((value) => format.quantity(value)).join('\u2002') }) }}
      </p>
      <v-alert v-if="timeline?.error" type="error">
        {{ say.failure(timeline.error) }}
        <div v-if="timeline.error.place" class="muted">{{ say.place(timeline.error.place) }}</div>
      </v-alert>
    </CardFrame>

    <CardFrame v-if="timeline?.running && timeline.taken.length > 0" :title="t('automations.taken')">
      <TakenList :id="id" :taken="timeline.taken" :may-give="mayGiveBack(info)" />
    </CardFrame>

    <div class="columns">
      <CardFrame v-if="automation && automation.drives.length > 0" :title="t('automations.drives')">
        <ul class="list">
          <li v-for="{ device, capability, critical, sharedWith } in automation.drives" :key="`${device}.${capability}`">
            <div>{{ say.target(`${device}.${capability}`) }}</div>
            <div v-if="critical || sharedWith.length > 0" class="muted metas">
              <span v-if="critical" class="text-warning font-weight-bold">{{ t('automations.critical') }}</span>
              <span v-if="sharedWith.length > 0">
                {{ t('automations.sharedWith', { names: sharedWith.map((other) => automations.nameOf(other)).join(', ') }) }}
              </span>
            </div>
          </li>
        </ul>
      </CardFrame>

      <CardFrame v-if="timeline && timeline.log.length > 0" :title="t('automations.log')">
        <ol class="list">
          <li v-for="line in timeline.log" :key="line.number" class="line">
            <time :datetime="line.at" class="muted time">{{ format.time(line.at) }}</time>
            <span class="text" :class="{ 'text-warning': line.level !== 'info', 'font-weight-bold': line.level === 'error' }">
              {{ say.logLine(line) }}
              <span v-if="line.target" class="muted">{{ line.target.includes('.') ? say.target(line.target) : automations.nameOf(line.target) }}</span>
            </span>
          </li>
        </ol>
      </CardFrame>

      <AutomationRuns v-if="session.can('history.view')" :id="id" :is-running="info.running" :started-at="timeline?.startedAt ?? null" />
    </div>
  </div>
  <template v-if="automations.error">
    <v-alert type="error" class="my-4" :text="errorText(automations.error)" />
    <v-btn :prepend-icon="icons.reload" @click="automations.load">{{ t('common.retry') }}</v-btn>
  </template>

  <AutomationDialog v-if="wasDescribing" :id="id" v-model="isDescribing" />
  <ConfirmDialog
    v-if="info"
    v-model="isDetaching"
    :title="t('blueprints.detachTitle', { name: info.name })"
    :confirm-label="t('blueprints.detach')"
    :action="detach"
  >
    <p class="muted ma-0">{{ t('automations.afterSave') }}</p>
    <p v-if="info.running" class="ma-0 text-warning font-weight-bold">{{ t('automations.stopsOnSave') }}</p>
  </ConfirmDialog>
  <ConfirmDialog
    v-if="info"
    v-model="isDeleting"
    :title="t('automations.deleteTitle', { name: info.name })"
    :confirm-label="t('common.delete')"
    :action="remove"
  />
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.columns {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
  align-items: start;
  gap: 16px;
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.text {
  flex: 1 1 160px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.metas {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
}

.blueprint {
  color: inherit;
}

.lanes {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-wrap: anywhere;
}

.line {
  display: flex;
  align-items: baseline;
  gap: 12px;
}

.time {
  flex: none;
  font-variant-numeric: tabular-nums;
}
</style>
