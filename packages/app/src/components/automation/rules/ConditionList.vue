<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { newCondition, read, remove, insert } from '../../../automations/content.ts';
import { icons } from '../../../brand/icons.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import ConditionEditor from './ConditionEditor.vue';
import ProblemsAt from './ProblemsAt.vue';

/** Conditions inside another. */
const props = defineProps<{ path: string }>();

const { t } = useI18n();
const rules = useRuleEditor();
const items = computed(() => {
  const list = read(rules.content, props.path);
  return Array.isArray(list) ? (list as unknown[]) : [];
});
</script>

<template>
  <div class="list">
    <ProblemsAt :path="path" />
    <div v-for="(_item, index) in items" :key="index" class="item">
      <ConditionEditor :path="`${path}/${index}`" :label="`${t('automations.places.conditions')} ${index + 1}`" />
      <v-btn
        icon="$close"
        :aria-label="t('editor.removeOf', { name: `${t('automations.places.conditions')} ${index + 1}` })"
        :disabled="rules.locked"
        color="raised"
        size="44"
        class="remove"
        @click="rules.replace(remove(rules.content, `${path}/${index}`))"
      />
    </div>
    <v-btn
      :prepend-icon="icons.add"
      :disabled="rules.locked"
      color="raised"
      class="align-self-start"
      @click="rules.replace(insert(rules.content, path, items.length, newCondition('attribute')))"
    >
      {{ t('editor.addCondition') }}
    </v-btn>
  </div>
</template>

<style scoped>
.list {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.remove {
  margin-top: 26px;
}
</style>
