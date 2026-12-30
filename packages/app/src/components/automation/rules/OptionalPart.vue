<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { read } from '../../../automations/content.ts';
import { icons } from '../../../brand/icons.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import RuleField from './RuleField.vue';

/** A part an item can do without: a button until it is there. */
const props = defineProps<{ path: string; label: string; initial: unknown }>();
defineSlots<{ default: (props: { id: string; wrong: boolean; value: unknown; set: (value: unknown) => void }) => unknown }>();

const { t } = useI18n();
const rules = useRuleEditor();
const value = computed(() => read(rules.content, props.path));
const set = (next: unknown) => rules.set(props.path, next);
</script>

<template>
  <v-btn
    v-if="value === undefined"
    :prepend-icon="icons.add"
    :disabled="rules.locked"
    :aria-label="t('editor.addPart', { name: label })"
    color="raised"
    class="add"
    @click="set(initial)"
  >
    {{ label }}
  </v-btn>
  <RuleField v-else v-slot="{ id, wrong }" :label="label" :path="path" optional>
    <slot :id="id" :wrong="wrong" :value="value" :set="set" />
  </RuleField>
</template>

<style scoped>
.add {
  min-height: 44px;
}
</style>
