<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useDevicesStore } from '../../stores/devices.ts';
import AppDialog from '../AppDialog.vue';
import LabeledField from '../LabeledField.vue';

/** Finds how a text names a command or a value of a device. */
const open = defineModel<boolean>({ required: true });
const emit = defineEmits<{ choose: [reference: string] }>();

const { t } = useI18n();
const devices = useDevicesStore();
const device = ref<string | null>(null);
const key = ref<string | null>(null);
watch(device, () => (key.value = null));

const deviceItems = computed(() => devices.list.map(({ id, name }) => ({ value: id, title: name })));
const keyItems = computed(() => {
  const { capabilities = [], attributes = [] } = devices.descriptions.get(device.value ?? '') ?? {};
  return [
    // One for a person only may still be looked at, unless it has no value.
    ...capabilities.filter(({ kind, isPersonOnly }) => !(isPersonOnly && kind === 'action')).map((capability) => ({ value: capability.key, title: capability.group ? `${capability.group}, ${capability.name}` : capability.name })),
    ...attributes.map((attribute) => ({ value: attribute.key, title: attribute.name })),
  ];
});

function submit(): void {
  if (device.value === null || key.value === null) return;
  open.value = false;
  emit('choose', `${device.value}.${key.value}`);
}
</script>

<template>
  <AppDialog v-model="open" :title="t('editor.reference')">
    <form id="reference" @submit.prevent="submit">
      <LabeledField v-slot="{ id }" :label="t('access.device')">
        <v-select :id="id" v-model="device" :items="deviceItems" hide-details />
      </LabeledField>
      <LabeledField v-slot="{ id }" :label="`${t('editor.targets.capability')} / ${t('editor.targets.attribute')}`">
        <v-select :id="id" v-model="key" :items="keyItems" :disabled="device === null" hide-details />
      </LabeledField>
    </form>
    <code v-if="device !== null && key !== null">{{ device }}.{{ key }}</code>
    <template #actions>
      <v-btn @click="open = false">{{ t('common.cancel') }}</v-btn>
      <v-btn type="submit" form="reference" color="primary" :disabled="key === null">{{ t('editor.insert') }}</v-btn>
    </template>
  </AppDialog>
</template>
