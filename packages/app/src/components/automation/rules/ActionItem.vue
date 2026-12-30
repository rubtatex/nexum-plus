<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { isFields, kindOf, newCondition, read, write } from '../../../automations/content.ts';
import { actionIcons, icons } from '../../../brand/icons.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import { useRuleText } from '../../../composables/rule-text.ts';
import ActionFields from './ActionFields.vue';
import ActionList from './ActionList.vue';
import BranchItem from './BranchItem.vue';
import RuleItem from './RuleItem.vue';

/** One action, and those inside it. */
const props = defineProps<{ path: string }>();

const { t } = useI18n();
const rules = useRuleEditor();
const say = useRuleText();

const action = computed(() => read(rules.content, props.path));
const kind = computed(() => kindOf(action.value));
const said = computed(() => say.action(action.value));
const branching = computed(() => (kind.value === 'choose' || kind.value === 'pick' || kind.value === 'together' ? kind.value : undefined));
const branches = computed(() => {
  const list = branching.value && isFields(action.value) ? action.value[branching.value] : undefined;
  return Array.isArray(list) ? list.length : 0;
});
const hasElse = computed(() => isFields(action.value) && 'else' in action.value);
const hasInner = computed(() => kind.value === 'repeat' || branching.value !== undefined);

function addBranch(): void {
  rules.add(`${props.path}/${branching.value}`, branching.value === 'choose' ? { if: newCondition('attribute'), actions: [] } : { actions: [] });
}
</script>

<template>
  <RuleItem :path="path" :icon="kind ? actionIcons[kind] : icons.warning" :title="said.title" :details="said.details">
    <ActionFields v-if="kind" :path="path" :kind="kind" />
    <template v-if="hasInner" #inner>
      <ActionList v-if="kind === 'repeat'" :path="`${path}/actions`" :label="said.title" />
      <template v-else-if="branching">
        <ol class="branches">
          <BranchItem v-for="number in branches" :key="number" :path="`${path}/${branching}/${number - 1}`" :kind="branching" :number="number" />
        </ol>
        <div class="adds">
          <v-btn :prepend-icon="icons.add" :disabled="rules.locked" color="raised" @click="addBranch">{{ t('editor.addBranch') }}</v-btn>
          <v-btn v-if="branching === 'choose' && !hasElse" :prepend-icon="icons.add" :disabled="rules.locked" color="raised" @click="rules.set(`${path}/else`, [])">
            {{ t('editor.addElse') }}
          </v-btn>
        </div>
        <template v-if="hasElse">
          <div class="else">
            <strong>{{ t('editor.else') }}</strong>
            <v-btn
              icon="$close"
              :aria-label="t('editor.removeOf', { name: t('editor.else') })"
              :disabled="rules.locked"
              color="raised"
              size="44"
              @click="rules.replace(write(rules.content, `${path}/else`, undefined))"
            />
          </div>
          <ActionList :path="`${path}/else`" :label="t('editor.else')" />
        </template>
      </template>
    </template>
  </RuleItem>
</template>

<style scoped>
.branches {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.adds {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.else {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
</style>
