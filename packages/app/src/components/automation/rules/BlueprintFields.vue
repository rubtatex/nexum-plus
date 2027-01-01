<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { textAt } from '../../../automations/content.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import { useBlueprints } from '../../../stores/blueprints.ts';
import BlueprintInputs from './BlueprintInputs.vue';
import RuleField from './RuleField.vue';

/** An action that stands for those of a blueprint: which one, and what it asks for. */
const props = defineProps<{ path: string }>();

const { t } = useI18n();
const rules = useRuleEditor();
const blueprints = useBlueprints();

const id = computed(() => textAt(rules.content, `${props.path}/blueprint`));
const blueprint = computed(() => blueprints.infoOf(id.value));
const choices = computed(() => {
  const known = (blueprints.list ?? []).filter(({ kind }) => kind === 'actions').map(({ id: value, name }) => ({ value, title: name }));
  return id.value === '' || known.some(({ value }) => value === id.value) ? known : [...known, { value: id.value, title: blueprints.nameOf(id.value) }];
});
</script>

<template>
  <RuleField v-slot="{ id: field, wrong }" :label="t('editor.actionKinds.blueprint')" :path="`${path}/blueprint`">
    <v-select
      :id="field"
      :model-value="id || null"
      :items="choices"
      :no-data-text="t('blueprints.empty')"
      :error="wrong"
      :disabled="rules.locked"
      hide-details
      @update:model-value="(value) => rules.set(path, { blueprint: value, with: {} })"
    />
  </RuleField>
  <template v-if="blueprint">
    <p v-if="blueprint.description" class="description">{{ blueprint.description }}</p>
    <BlueprintInputs :key="blueprint.id" :path="path" :blueprint="blueprint" />
  </template>
</template>

<style scoped>
.description {
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-line;
}
</style>
