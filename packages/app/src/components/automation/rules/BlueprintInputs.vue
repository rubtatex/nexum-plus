<script setup lang="ts">
import type { Blueprint } from '@nexumplus/core/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { isFields, read } from '../../../automations/content.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import BlueprintInput from './BlueprintInput.vue';
import ProblemsAt from './ProblemsAt.vue';

/** Everything a blueprint asks for, where it is used: `path` is the place of the `blueprint` key. */
const props = defineProps<{ path: string; blueprint: Blueprint }>();

const { t } = useI18n();
const rules = useRuleEditor();

const values = computed(() => {
  const found = read(rules.content, `${props.path}/with`);
  return isFields(found) ? found : {};
});
const put = (next: Record<string, unknown>) => rules.set(`${props.path}/with`, next);
const known = computed(() => new Set(props.blueprint.inputs.map(({ key }) => key)));
/** What an update left behind: the blueprint no longer asks for it. */
const strays = computed(() => Object.keys(values.value).filter((key) => !known.value.has(key)));
const forget = () => put(Object.fromEntries(Object.entries(values.value).filter(([key]) => known.value.has(key))));
</script>

<template>
  <div class="inputs">
    <BlueprintInput
      v-for="input in blueprint.inputs"
      :key="input.key"
      :path="`${path}/with/${input.key}`"
      :input="input"
      :value="values[input.key]"
      @change="(value) => put({ ...values, [input.key]: value })"
    />
    <ProblemsAt :path="`${path}/with`" />
    <v-btn v-if="strays.length > 0" :disabled="rules.locked" color="raised" class="align-self-start" @click="forget">
      {{ t('blueprints.forget', { names: strays.join(', ') }) }}
    </v-btn>
  </div>
</template>

<style scoped>
.inputs {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
</style>
