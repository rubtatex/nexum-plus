<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { textAt } from '../../../automations/content.ts';
import { icons } from '../../../brand/icons.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import { useBlueprints } from '../../../stores/blueprints.ts';
import AcceptedControls from './AcceptedControls.vue';
import BlueprintInputs from './BlueprintInputs.vue';
import ProblemsAt from './ProblemsAt.vue';
import RuleField from './RuleField.vue';

/** An automation made from a blueprint: what it asks for, and what only a person may accept. */
const { t } = useI18n();
const rules = useRuleEditor();
const blueprints = useBlueprints();

const id = computed(() => textAt(rules.content, '/blueprint'));
const blueprint = computed(() => blueprints.infoOf(id.value));
/** Only a new one still has its blueprint to choose. */
const isChoosing = computed(() => rules.self === undefined);
const choices = computed(() => (blueprints.list ?? []).filter(({ kind }) => kind === 'automation').map(({ id: value, name }) => ({ value, title: name })));
</script>

<template>
  <div class="linked">
    <ProblemsAt path="" />
    <section class="part">
      <RuleField v-if="isChoosing" v-slot="{ id: field, wrong }" :label="t('nav.blueprint')" path="/blueprint">
        <v-select
          :id="field"
          :model-value="id || null"
          :items="choices"
          :no-data-text="t('blueprints.empty')"
          :error="wrong"
          :disabled="rules.locked"
          hide-details
          @update:model-value="(value) => rules.set('', { blueprint: value, with: {} })"
        />
      </RuleField>
      <h2 v-else class="card-title with-icon">
        <v-icon :icon="icons.blueprint" size="18" />
        <router-link :to="{ name: 'blueprint', params: { id } }" class="link">{{ blueprints.nameOf(id) }}</router-link>
      </h2>
      <p v-if="blueprint?.author" class="muted ma-0">{{ t('blueprints.by', { author: blueprint.author }) }}</p>
      <p v-if="blueprint?.description" class="description">{{ blueprint.description }}</p>
      <ProblemsAt v-if="!isChoosing" path="/blueprint" />
    </section>
    <BlueprintInputs v-if="blueprint" :key="blueprint.id" path="" :blueprint="blueprint" />
    <AcceptedControls />
  </div>
</template>

<style scoped>
.linked {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.part {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.link {
  color: inherit;
}

.description {
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-line;
}
</style>
