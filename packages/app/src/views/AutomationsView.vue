<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { icons } from '../brand/icons.ts';
import AutomationRow from '../components/automation/AutomationRow.vue';
import { useErrorText } from '../composables/action.ts';
import { automationTopic, useAutomations } from '../stores/automations.ts';
import { useTopics } from '../stores/live.ts';

const { t } = useI18n();
const errorText = useErrorText();
const automations = useAutomations();

// Only what runs has something to tell.
useTopics(() => automations.list?.filter(({ running }) => running).map(({ id }) => automationTopic(id)) ?? []);
</script>

<template>
  <v-menu v-if="automations.mayManage" location="bottom start" offset="4" min-width="200">
    <template #activator="{ props: menu }">
      <v-btn v-bind="menu" color="primary" :prepend-icon="icons.add" class="mb-4 me-2">{{ t('automations.new') }}</v-btn>
    </template>
    <v-list>
      <v-list-item
        v-for="kind in (['rules', 'script'] as const)"
        :key="kind"
        :prepend-icon="kind === 'script' ? icons.script : icons.order"
        :title="t(`automations.kinds.${kind}`)"
        :to="{ name: 'automation-new', query: { kind } }"
      />
      <v-list-item :prepend-icon="icons.blueprint" :title="t('automations.fromBlueprint')" :to="{ name: 'automation-new', query: { kind: 'blueprint' } }" />
    </v-list>
  </v-menu>
  <v-btn v-if="automations.mayManage" :prepend-icon="icons.blueprint" :to="{ name: 'blueprints' }" class="mb-4">{{ t('nav.blueprints') }}</v-btn>
  <p v-if="automations.list?.length === 0" class="empty">{{ t('automations.empty') }}</p>
  <ul v-else class="list">
    <AutomationRow v-for="automation in automations.list" :key="automation.id" :automation="automation" />
  </ul>
  <template v-if="automations.error">
    <v-alert type="error" class="my-4" :text="errorText(automations.error)" />
    <v-btn :prepend-icon="icons.reload" @click="automations.load">{{ t('common.retry') }}</v-btn>
  </template>
</template>

<style scoped>
.list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.empty {
  margin: 0;
  padding: 44px 24px;
  border: 1px dashed rgb(var(--v-theme-outline));
  border-radius: 12px;
  text-align: center;
}
</style>
