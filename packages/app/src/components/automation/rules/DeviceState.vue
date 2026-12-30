<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { read, textAt } from '../../../automations/content.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import { useRuleText } from '../../../composables/rule-text.ts';
import { useDevicesStore } from '../../../stores/devices.ts';
import RuleField from './RuleField.vue';

/** A device, and whether it can be reached: a condition says how it `is`, a trigger what it `becomes`. */
const props = defineProps<{ path: string; name: 'is' | 'becomes' }>();

const { t } = useI18n();
const rules = useRuleEditor();
const devices = useDevicesStore();
const say = useRuleText();
const device = computed(() => textAt(rules.content, `${props.path}/device`));
const items = computed(() => {
  const known = devices.list.map(({ id }) => ({ value: id, title: say.deviceName(id) }));
  return device.value === '' || known.some(({ value }) => value === device.value) ? known : [...known, { value: device.value, title: device.value }];
});
const states = computed(() => (['available', 'unavailable'] as const).map((value) => ({ value, title: t(`editor.availability.${value}`) })));
</script>

<template>
  <div class="row">
    <RuleField v-slot="{ id, wrong }" :label="t('access.device')" :path="`${path}/device`">
      <v-select
        :id="id"
        :model-value="device || null"
        :items="items"
        :error="wrong"
        :disabled="rules.locked"
        hide-details
        @update:model-value="(value) => rules.set(`${path}/device`, value)"
      />
    </RuleField>
    <RuleField v-slot="{ id, wrong }" :label="t('editor.state')" :path="`${path}/${name}`">
      <v-select
        :id="id"
        :model-value="read(rules.content, `${path}/${name}`)"
        :items="states"
        :error="wrong"
        :disabled="rules.locked"
        hide-details
        @update:model-value="(value) => rules.set(`${path}/${name}`, value)"
      />
    </RuleField>
  </div>
</template>

<style scoped>
.row {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}

.row > .field {
  flex: 1 1 200px;
}
</style>
