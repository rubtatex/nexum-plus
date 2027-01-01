<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import type { useAutomationRun } from '../../composables/automation-run.ts';
import { useRuleText } from '../../composables/rule-text.ts';
import ConfirmDialog from '../ConfirmDialog.vue';

/** Starts or stops an automation, when the server says that it may be. */
const props = defineProps<{ run: ReturnType<typeof useAutomationRun>; name: string; frozen?: boolean }>();

const { t } = useI18n();
const say = useRuleText();
/** Its author may have chosen what it says. */
const label = computed(() => props.run.info?.startLabel ?? t('automations.start'));
</script>

<template>
  <v-btn
    v-if="run.mayStop"
    :prepend-icon="icons.end"
    :disabled="frozen || run.disabled"
    :loading="run.busy"
    :aria-label="t('automations.stopOf', { name })"
    color="surface-variant"
    @click="run.stop"
  >
    {{ t('automations.stop') }}
  </v-btn>
  <v-btn
    v-else-if="run.mayStart"
    :prepend-icon="icons.start"
    :disabled="frozen || run.disabled"
    :loading="run.busy"
    :aria-label="run.info?.startLabel ? `${label}, ${name}` : t('automations.startOf', { name })"
    color="primary"
    @click="run.start"
  >
    {{ label }}
  </v-btn>
  <ConfirmDialog
    :model-value="run.isAsking"
    :title="t('automations.startTitle', { name })"
    :confirm-label="label"
    :action="run.confirm"
    reversible
    @update:model-value="run.setAsking"
  >
    <ul class="critical">
      <li v-for="{ device, capability } in run.asked?.confirm" :key="`${device}.${capability}`" class="with-icon">
        <v-icon :icon="icons.warning" color="warning" size="16" />
        <span><strong>{{ say.target(`${device}.${capability}`) }}</strong>, {{ t('automations.critical') }}</span>
      </li>
    </ul>
  </ConfirmDialog>
</template>

<style scoped>
.critical {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
</style>
