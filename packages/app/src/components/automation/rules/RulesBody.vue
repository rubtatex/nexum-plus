<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  CONDITION_KINDS,
  newCondition,
  newTrigger,
  read,
  TRIGGER_KINDS,
  triggerKindOf,
  usesBlueprint,
  type ConditionKind,
  type TriggerKind,
} from '../../../automations/content.ts';
import { icons } from '../../../brand/icons.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import { useRuleText } from '../../../composables/rule-text.ts';
import CheckItem from '../../CheckItem.vue';
import AcceptedControls from './AcceptedControls.vue';
import ActionList from './ActionList.vue';
import AddMenu from './AddMenu.vue';
import ConditionEditor from './ConditionEditor.vue';
import ProblemsAt from './ProblemsAt.vue';
import RuleField from './RuleField.vue';
import RuleItem from './RuleItem.vue';
import TriggerFields from './TriggerFields.vue';

/** What starts it, on which conditions, and what it does. */
const { t } = useI18n();
const rules = useRuleEditor();
const say = useRuleText();

const listAt = (path: string) => {
  const list = read(rules.content, path);
  return Array.isArray(list) ? (list as unknown[]) : [];
};
const triggers = computed(() => listAt('/triggers'));
const conditions = computed(() => listAt('/conditions'));
const hasButton = computed(() => triggers.value.some((trigger) => triggerKindOf(trigger) === 'button'));
/** There is one button at most. */
const triggerKinds = computed(() => TRIGGER_KINDS.filter((kind) => kind !== 'button' || !hasButton.value).map((value) => ({ value, title: t(`editor.triggerKinds.${value}`), icon: icons.trigger })));
const conditionKinds = computed(() => CONDITION_KINDS.map((value) => ({ value, title: t(`editor.conditionKinds.${value}`), icon: icons.condition })));
const modes = computed(() => (['ignore', 'restart'] as const).map((value) => ({ value, title: t(`editor.whenRunningChoices.${value}`) })));
/** Conditions and options say nothing of a button. */
const hasTriggers = computed(() => triggers.value.some((trigger) => triggerKindOf(trigger) !== 'button'));
/** They only say something about a trigger, but never hide what is written. */
const hasOptions = computed(() => ['when_running', 'allow_critical_unattended'].some((key) => read(rules.content, `/${key}`) !== undefined));
/** What a blueprint does may change: its critical controls are accepted one by one. */
const isByName = computed(() => usesBlueprint(rules.content) || Array.isArray(read(rules.content, '/allow_critical_unattended')));
</script>

<template>
  <div class="rules">
    <ProblemsAt path="" />
    <section class="part">
      <h2 class="card-title">{{ t('editor.triggers') }}</h2>
      <p v-if="triggers.length === 0" class="muted ma-0">{{ t('editor.noTrigger') }}</p>
      <ul v-else class="items">
        <RuleItem v-for="(trigger, index) in triggers" :key="index" :path="`/triggers/${index}`" :icon="icons.trigger" :title="say.trigger(trigger)">
          <TriggerFields :path="`/triggers/${index}`" />
        </RuleItem>
      </ul>
      <ProblemsAt path="/triggers" />
      <AddMenu :label="t('editor.addTrigger')" :choices="triggerKinds" @choose="(kind) => rules.add('/triggers', newTrigger(kind as TriggerKind))" />
    </section>

    <section v-if="hasTriggers || conditions.length > 0" class="part">
      <h2 class="card-title">{{ t('editor.conditions') }}</h2>
      <ul v-if="conditions.length > 0" class="items">
        <RuleItem v-for="(condition, index) in conditions" :key="index" :path="`/conditions/${index}`" :icon="icons.condition" :title="say.condition(condition)">
          <ConditionEditor :path="`/conditions/${index}`" bare />
        </RuleItem>
      </ul>
      <ProblemsAt path="/conditions" />
      <AddMenu :label="t('editor.addCondition')" :choices="conditionKinds" @choose="(kind) => rules.add('/conditions', newCondition(kind as ConditionKind))" />
    </section>

    <section class="part">
      <h2 class="card-title">{{ t('editor.actions') }}</h2>
      <ActionList path="/actions" :label="t('editor.actions')" />
    </section>

    <section v-if="hasTriggers || hasOptions" class="part">
      <h2 class="card-title">{{ t('editor.options') }}</h2>
      <RuleField v-slot="{ id, wrong }" :label="t('editor.whenRunning')" path="/when_running">
        <v-select
          :id="id"
          :model-value="read(rules.content, '/when_running') ?? 'ignore'"
          :items="modes"
          :error="wrong"
          :disabled="rules.locked"
          hide-details
          @update:model-value="(mode) => rules.set('/when_running', mode)"
        />
      </RuleField>
      <AcceptedControls v-if="isByName" />
      <CheckItem
        v-else
        :model-value="read(rules.content, '/allow_critical_unattended') === true"
        :label="t('editor.unattended')"
        :disabled="rules.locked"
        @update:model-value="(allowed) => rules.set('/allow_critical_unattended', allowed || undefined)"
      />
      <ProblemsAt path="/allow_critical_unattended" />
    </section>
  </div>
</template>

<style scoped>
.rules {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.part {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.items {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
</style>
