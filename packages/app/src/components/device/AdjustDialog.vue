<script setup lang="ts">
import type { AdjustmentRequest, Capability, Device } from '@nexumplus/core/api-types';
import { computed, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAction } from '../../composables/action.ts';
import { isNumeric } from '../../devices/capabilities.ts';
import { useDevicesStore } from '../../stores/devices.ts';
import { useSessionStore } from '../../stores/session.ts';
import AppDialog from '../AppDialog.vue';
import LabeledField from '../LabeledField.vue';

/** The safe value and the sensitivity of a capability that its integration cannot judge. */
const props = defineProps<{ device: Device; capability: Capability }>();
const open = defineModel<boolean>({ required: true });

const { t } = useI18n();
const { api } = useSessionStore();
const devices = useDevicesStore();
const { busy, error, run } = useAction();

/** Stands for "leave it as it is", which no option of a device can be mistaken for. */
const STAYS = Symbol('stays');
const SET = Symbol('set');

const form = reactive<{ safe: unknown; number: string; sensitivity: Capability['sensitivity'] }>({
  safe: STAYS,
  number: '',
  sensitivity: 'high',
});
const valid = ref(false);

const stays = { value: STAYS, title: t('stop.stays') };
/** Nothing to choose for a text or an action: no value of theirs is known to be safe. */
const choices = computed(() => {
  const { capability } = props;
  if (isNumeric(capability)) return [{ value: SET, title: t('adjust.goTo') }, stays];
  if (capability.kind === 'toggle') {
    return [{ value: false, title: t('device.off') }, { value: true, title: t('device.on') }, stays];
  }
  if (capability.kind === 'choice') {
    return [...capability.options.map(({ value, label }) => ({ value, title: label })), stays];
  }
  return [];
});
const sensitivities = (['none', 'low', 'high', 'critical'] as const).map((value) => ({
  value,
  title: t(`adjust.sensitivities.${value}`),
}));

watch(
  open,
  (isOpen) => {
    if (!isOpen) return;
    const { capability } = props;
    const { safeValue } = capability;
    form.sensitivity = capability.sensitivity;
    form.safe = safeValue === null ? STAYS : isNumeric(capability) ? SET : safeValue;
    form.number = String(isNumeric(capability) ? (safeValue ?? capability.min) : '');
  },
  { immediate: true },
);

function checkNumber(value: string): true | string {
  if (!isNumeric(props.capability)) return true;
  const { min, max } = props.capability;
  return (value !== '' && Number(value) >= min && Number(value) <= max) || t('rules.range', { min, max });
}

async function submit(): Promise<void> {
  if (!valid.value) return;
  const { device, capability } = props;
  const safeValue = form.safe === STAYS ? null : form.safe === SET ? Number(form.number) : form.safe;
  const body = {
    ...(choices.value.length > 0 && { safeValue }),
    sensitivity: form.sensitivity,
  } as AdjustmentRequest;
  if (await run(async () => devices.accept(await api.devices.adjust(device.id, capability.key, body)))) {
    open.value = false;
  }
}
</script>

<template>
  <AppDialog v-model="open" :title="capability.name" :persistent="busy" @after-leave="error = undefined">
    <v-form id="adjust" v-model="valid" @submit.prevent="submit">
      <LabeledField v-if="choices.length > 0" v-slot="{ id }" :label="t('adjust.safeValue')">
        <v-select :id="id" v-model="form.safe" :items="choices" />
      </LabeledField>
      <LabeledField v-if="form.safe === SET && isNumeric(capability)" v-slot="{ id }" :label="t('adjust.value')">
        <v-text-field
          :id="id"
          v-model="form.number"
          :rules="[checkNumber]"
          :suffix="capability.unit"
          type="number"
          step="any"
        />
      </LabeledField>
      <LabeledField v-slot="{ id }" :label="t('adjust.sensitivity')">
        <v-select :id="id" v-model="form.sensitivity" :items="sensitivities" />
      </LabeledField>
    </v-form>
    <v-alert v-if="error" type="error" :text="error" />
    <template #actions>
      <v-btn :disabled="busy" @click="open = false">{{ t('common.cancel') }}</v-btn>
      <v-btn type="submit" form="adjust" color="primary" :loading="busy">{{ t('common.save') }}</v-btn>
    </template>
  </AppDialog>
</template>
