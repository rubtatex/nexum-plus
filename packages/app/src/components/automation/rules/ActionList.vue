<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { ACTION_KINDS, newAction, read, type ActionKind } from '../../../automations/content.ts';
import { actionIcons } from '../../../brand/icons.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import ActionItem from './ActionItem.vue';
import AddMenu from './AddMenu.vue';
import ProblemsAt from './ProblemsAt.vue';

/** Actions one after the other. */
const props = defineProps<{ path: string; label: string }>();

const { t } = useI18n();
const rules = useRuleEditor();
const count = computed(() => {
  const list = read(rules.content, props.path);
  return Array.isArray(list) ? list.length : 0;
});
const choices = computed(() => ACTION_KINDS.map((value) => ({ value, title: t(`editor.actionKinds.${value}`), icon: actionIcons[value] })));
</script>

<template>
  <div class="list" role="group" :aria-label="label">
    <ol v-if="count > 0" class="items">
      <ActionItem v-for="number in count" :key="number" :path="`${path}/${number - 1}`" />
    </ol>
    <ProblemsAt :path="path" />
    <AddMenu :label="t('editor.addAction')" :choices="choices" @choose="(kind) => rules.add(path, newAction(kind as ActionKind))" />
  </div>
</template>

<style scoped>
.list,
.items {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.items {
  margin: 0;
  padding: 0;
  list-style: none;
}
</style>
