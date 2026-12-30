<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { actionIcons, icons } from '../../brand/icons.ts';
import { toClock } from '../../automations/duration.ts';
import { progressOf, type Lane, type ShownAction } from '../../automations/timeline.ts';
import { useNow } from '../../composables/now.ts';
import { useRuleText } from '../../composables/rule-text.ts';

/** One branch of a run: its action in progress, how far it is, and the one to come. */
const props = defineProps<{
  lane: Lane;
  /** Nothing after the action in progress means the end, instead of something nobody knows. */
  ends?: boolean;
  compact?: boolean;
}>();

const { t } = useI18n();
const say = useRuleText();

const now = useNow(() => props.lane.now !== undefined);
const progress = computed(() => props.lane.now && progressOf(props.lane.now, now.value));
const remaining = computed(() => {
  const left = progress.value?.remainingMs;
  if (left === undefined) return undefined;
  // Rounded up, so that nothing is shown as over before it is.
  const time = toClock(Math.ceil(left / 1_000) * 1_000);
  return t(props.lane.now?.kind === 'wait_until' ? 'automations.remainingAtMost' : 'automations.remaining', { time });
});
const share = computed(() => {
  const { elapsedMs = 0, remainingMs } = progress.value ?? {};
  return remainingMs === undefined ? undefined : elapsedMs / Math.max(1, elapsedMs + remainingMs);
});

const iconOf = ({ kind }: ShownAction): string =>
  Object.hasOwn(actionIcons, kind) ? actionIcons[kind as keyof typeof actionIcons] : kind === 'decision' ? icons.condition : icons.script;

function describe(action: ShownAction | undefined) {
  if (!action) return undefined;
  const { title, details } = say.shown(action);
  const { kind, durationMs, drawn, skipped, pass, passes } = action;
  const time = durationMs === undefined ? undefined : say.duration(durationMs);
  const turn =
    pass === undefined ? undefined : passes === undefined ? t('automations.pass', { pass }) : t('automations.passOf', { pass, passes });
  return {
    icon: iconOf(action),
    title,
    details: [...details, ...(time === undefined ? [] : [kind === 'wait_until' ? t('editor.said.atMost', { time }) : time]), ...(turn ? [turn] : [])],
    drawn: drawn === true,
    skipped: skipped === true,
  };
}
const current = computed(() => describe(props.lane.now));
const following = computed(() => describe(props.lane.next));
</script>

<template>
  <div class="lane" :class="{ 'lane--compact': compact }">
    <div v-if="current" class="action" :aria-label="t('automations.now')" role="group">
      <span class="tile icon" :class="{ 'icon--off': current.skipped }"><v-icon :icon="current.icon" /></span>
      <div class="text">
        <strong class="title">{{ current.title }}</strong>
        <div class="muted metas">
          <span v-for="(detail, index) in current.details" :key="index">{{ detail }}</span>
          <span v-if="current.drawn" class="with-icon text-accent"><v-icon :icon="icons.draw" size="14" />{{ t('automations.drawn') }}</span>
          <span v-if="current.skipped" class="text-warning font-weight-bold">{{ t('automations.skipped') }}</span>
        </div>
      </div>
    </div>
    <template v-if="current && progress">
      <div v-if="share !== undefined" :key="lane.now?.startedAt" class="bar" aria-hidden="true">
        <div class="bar__done" :style="{ transform: `scaleX(${share})` }" />
      </div>
      <div class="muted times">
        <span v-if="!compact || remaining === undefined">{{ t('automations.elapsed', { time: toClock(progress.elapsedMs) }) }}</span>
        <span v-if="remaining" class="ml-auto">{{ remaining }}</span>
      </div>
    </template>
    <div v-if="following || (ends && current)" class="next" role="group" :aria-label="t('automations.next')">
      <span class="muted next__label">{{ t('automations.next') }}</span>
      <div v-if="following" class="text">
        <span class="title with-icon"><v-icon :icon="following.icon" size="14" />{{ following.title }}</span>
        <div v-if="following.details.length > 0 || following.drawn || following.skipped" class="muted metas">
          <span v-for="(detail, index) in following.details" :key="index">{{ detail }}</span>
          <span v-if="following.drawn" class="with-icon text-accent"><v-icon :icon="icons.draw" size="14" />{{ t('automations.drawn') }}</span>
          <span v-if="following.skipped" class="text-warning font-weight-bold">{{ t('automations.skipped') }}</span>
        </div>
      </div>
      <span v-else>{{ t('automations.end') }}</span>
    </div>
  </div>
</template>

<style scoped>
.lane {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border-radius: 10px;
  background: rgb(var(--v-theme-raised));
}

.lane--compact {
  gap: 8px;
  padding: 12px;
}

.action {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.icon {
  background: rgb(var(--v-theme-selected));
}

.icon--off {
  color: rgb(var(--v-theme-muted));
}

.text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.title {
  line-height: 1.3;
}

.metas {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
}

.bar {
  height: 6px;
  overflow: hidden;
  border-radius: 3px;
  background: rgb(var(--v-theme-outline));
}

.bar__done {
  height: 100%;
  background: rgb(var(--v-theme-accent));
  transform-origin: left;
  transition: transform 250ms linear;
}

.times {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-variant-numeric: tabular-nums;
}

.next {
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding-top: 10px;
  border-top: 1px solid rgb(var(--v-theme-outline));
}

.next__label {
  flex: none;
  min-width: 52px;
}
</style>
