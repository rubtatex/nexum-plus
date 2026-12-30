<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRecording } from '../../composables/log-feed.ts';
import { canOpen } from '../../router/index.ts';
import { useSessionStore } from '../../stores/session.ts';
import StateAlert from '../integrations/StateAlert.vue';

/** Says that nothing is recorded, and why. Nothing when all is well. Its topic is followed by whoever shows it. */
const props = defineProps<{
  /** With the way to the settings, for who may change them. */
  linked?: boolean;
}>();

const { t, te } = useI18n();
const session = useSessionStore();
const { isOff, problem } = useRecording();

const text = computed(() => {
  if (problem.value !== undefined) return te(`history.problems.${problem.value}`) ? t(`history.problems.${problem.value}`) : problem.value;
  return isOff.value ? t('log.off') : undefined;
});
const hasWay = computed(() => props.linked && session.can('history.manage') && canOpen('system.view'));
</script>

<template>
  <StateAlert v-if="text !== undefined" :text="text" :action="hasWay ? t('automations.settings') : undefined" @act="$router.push({ name: 'system' })" />
</template>
