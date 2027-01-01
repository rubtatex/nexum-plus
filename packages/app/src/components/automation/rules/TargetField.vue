<script setup lang="ts">
import type { Attribute, Capability } from '@nexumplus/core/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { textAt } from '../../../automations/content.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import { useRuleText } from '../../../composables/rule-text.ts';
import { useDevicesStore } from '../../../stores/devices.ts';
import RuleField from './RuleField.vue';

/** A command or a value of a device: the device first, then what it has. One that is no longer there stays. */
const props = defineProps<{ path: string; from: 'capability' | 'attribute'; accept?: (capability: Capability) => boolean; acceptAttribute?: (attribute: Attribute) => boolean; label?: string }>();
/** Set here, so that what goes with it can follow in one change. */
const emit = defineEmits<{ choose: [target: string] }>();

const { t } = useI18n();
const rules = useRuleEditor();
const devices = useDevicesStore();
const say = useRuleText();

const target = computed(() => textAt(rules.content, props.path));
const parts = computed(() => {
  const at = target.value.indexOf('.');
  return at === -1 ? { device: target.value, key: '' } : { device: target.value.slice(0, at), key: target.value.slice(at + 1) };
});

function keysOf(id: string): { value: string; title: string }[] {
  const device = devices.descriptions.get(id);
  if (!device) return [];
  if (props.from === 'attribute') return device.attributes.filter((attribute) => props.acceptAttribute?.(attribute) ?? true).map(({ key, name }) => ({ value: key, title: name }));
  return device.capabilities
    .filter((capability) => props.accept?.(capability) ?? true)
    .map(({ key, name, group }) => ({ value: key, title: group ? `${group}, ${name}` : name }));
}
const keep = (items: { value: string; title: string }[], value: string, title: string) =>
  value === '' || items.some((item) => item.value === value) ? items : [...items, { value, title }];

const deviceItems = computed(() =>
  keep(
    devices.list.filter(({ id }) => keysOf(id).length > 0).map(({ id }) => ({ value: id, title: say.deviceName(id) })),
    parts.value.device,
    say.deviceName(parts.value.device),
  ),
);
const keyItems = computed(() => keep(keysOf(parts.value.device), parts.value.key, parts.value.key));

function chooseDevice(id: string): void {
  const keys = keysOf(id);
  const same = keys.find(({ value }) => value === parts.value.key) ?? (keys.length === 1 ? keys[0] : undefined);
  emit('choose', `${id}.${same?.value ?? ''}`);
}
</script>

<template>
  <RuleField v-slot="{ id, wrong }" :label="label ?? t(`editor.targets.${from}`)" :path="path">
    <v-select
      :id="id"
      :model-value="parts.device || null"
      :items="deviceItems"
      :placeholder="t('access.device')"
      :aria-label="t('access.device')"
      :error="wrong && (parts.device === '' || parts.key !== '')"
      :disabled="rules.locked"
      hide-details
      class="part"
      @update:model-value="(device) => chooseDevice(String(device))"
    />
    <v-select
      :model-value="parts.key || null"
      :items="keyItems"
      :placeholder="t(`editor.targets.${from}`)"
      :aria-label="t(`editor.targets.${from}`)"
      :error="wrong"
      :disabled="rules.locked || parts.device === ''"
      hide-details
      class="part"
      @update:model-value="(key) => emit('choose', `${parts.device}.${key}`)"
    />
  </RuleField>
</template>

<style scoped>
.part {
  flex: 1 1 150px;
  min-width: 0;
}
</style>
