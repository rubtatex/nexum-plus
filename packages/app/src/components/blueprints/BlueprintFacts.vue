<script setup lang="ts">
import type { BlueprintPreview } from '@nexumplus/core/api-types';
import { useI18n } from 'vue-i18n';

/** What a blueprint says of itself. The words of its author: text, and nothing else. */
defineProps<{ blueprint: NonNullable<BlueprintPreview['blueprint']>; source: string | null }>();

const { t } = useI18n();
</script>

<template>
  <dl class="facts">
    <div>
      <dt>{{ t('blueprints.kind') }}</dt>
      <dd>{{ t(`blueprints.kinds.${blueprint.kind}`) }}</dd>
    </div>
    <div v-if="blueprint.author">
      <dt>{{ t('blueprints.author') }}</dt>
      <dd>{{ blueprint.author }}</dd>
    </div>
    <div v-if="source">
      <dt>{{ t('blueprints.source') }}</dt>
      <!-- The server only keeps addresses of GitHub. -->
      <dd><a :href="source" target="_blank" rel="noopener noreferrer">{{ source }}</a></dd>
    </div>
    <div v-if="blueprint.inputs.length > 0">
      <dt>{{ t('blueprints.inputs') }}</dt>
      <dd>{{ blueprint.inputs.map(({ name }) => name).join(', ') }}</dd>
    </div>
  </dl>
  <p v-if="blueprint.description" class="description">{{ blueprint.description }}</p>
</template>

<style scoped>
.facts {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
}

.facts > div {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
}

dt {
  flex: none;
  color: rgb(var(--v-theme-muted));
}

dd {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  text-align: end;
}

a {
  color: rgb(var(--v-theme-accent));
}

/* What scrolls would otherwise give up all its height to the rest of a dialog. */
.description {
  flex: none;
  max-height: 12em;
  margin: 0;
  overflow-y: auto;
  overflow-wrap: anywhere;
  white-space: pre-line;
}
</style>
