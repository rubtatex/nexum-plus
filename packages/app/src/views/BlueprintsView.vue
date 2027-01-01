<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../brand/icons.ts';
import BlueprintImportDialog from '../components/blueprints/BlueprintImportDialog.vue';
import { useErrorText } from '../composables/action.ts';
import { useBlueprints } from '../stores/blueprints.ts';

const { t } = useI18n();
const errorText = useErrorText();
const blueprints = useBlueprints();
const isImporting = ref(false);
</script>

<template>
  <div class="buttons">
    <v-btn color="primary" :prepend-icon="icons.download" @click="isImporting = true">{{ t('blueprints.import') }}</v-btn>
    <v-btn :prepend-icon="icons.add" :to="{ name: 'blueprint-new' }">{{ t('nav.blueprint-new') }}</v-btn>
  </div>
  <p v-if="blueprints.list?.length === 0" class="empty">{{ t('blueprints.empty') }}</p>
  <ul v-else class="list">
    <li v-for="blueprint in blueprints.list" :key="blueprint.id" class="row-card row">
      <router-link :to="{ name: 'blueprint', params: { id: blueprint.id } }" class="link">
        <span class="tile"><v-icon :icon="icons.blueprint" /></span>
        <span class="text">
          <strong>{{ blueprint.name }}</strong>
          <span class="muted metas">
            <span v-if="!blueprint.valid" class="text-warning font-weight-bold">{{ t('automations.refusals.invalid_automation') }}</span>
            <span>{{ t(`blueprints.kinds.${blueprint.kind}`) }}</span>
            <span v-if="blueprint.author">{{ t('blueprints.by', { author: blueprint.author }) }}</span>
            <span>{{ blueprint.source ? 'GitHub' : t('blueprints.local') }}</span>
            <span>{{ t('blueprints.used', blueprint.automations.length) }}</span>
          </span>
        </span>
      </router-link>
      <v-btn
        v-if="blueprint.kind === 'automation' && blueprint.valid"
        :prepend-icon="icons.add"
        :aria-label="t('blueprints.useOf', { name: blueprint.name })"
        :to="{ name: 'automation-new', query: { blueprint: blueprint.id } }"
      >
        {{ t('nav.automation') }}
      </v-btn>
    </li>
  </ul>
  <template v-if="blueprints.error">
    <v-alert type="error" class="my-4" :text="errorText(blueprints.error)" />
    <v-btn :prepend-icon="icons.reload" @click="blueprints.load">{{ t('common.retry') }}</v-btn>
  </template>
  <BlueprintImportDialog v-model="isImporting" />
</template>

<style scoped>
.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 16px;
}

.list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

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

.empty {
  margin: 0;
  padding: 44px 24px;
  border: 1px dashed rgb(var(--v-theme-outline));
  border-radius: 12px;
  text-align: center;
}
</style>
