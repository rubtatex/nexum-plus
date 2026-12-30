<script setup lang="ts">
import type { Device } from '@nexumplus/core/api-types';
import { computed, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAction } from '../../composables/action.ts';
import { ceilingRange, type NumericCapability } from '../../devices/capabilities.ts';
import { useDevicesStore } from '../../stores/devices.ts';
import { useSessionStore } from '../../stores/session.ts';
import AppDialog from '../AppDialog.vue';
import LabeledField from '../LabeledField.vue';

/** The limits users set for one capability. An empty field leaves what the integration declares. */
const props = defineProps<{ device: Device; capability: NumericCapability }>();
const open = defineModel<boolean>({ required: true });

const { t } = useI18n();
const { api } = useSessionStore();
const devices = useDevicesStore();
const { busy, error, run } = useAction();

const form = reactive({ max: '', maxRise: '' });
const valid = ref(false);

const current = computed(() => props.device.userLimits.find(({ capability }) => capability === props.capability.key));
const range = computed(() => ceilingRange(props.capability));
/** Undefined when the integration lets it rise freely. */
const fastest = computed(() => props.capability.limits?.maxRise);
const unit = computed(() => props.capability.unit ?? '');

watch(
  open,
  (isOpen) => {
    if (!isOpen) return;
    form.max = String(current.value?.max ?? '');
    form.maxRise = String(current.value?.maxRise ?? '');
  },
  { immediate: true },
);

function checkMax(value: string): true | string {
  const { min, max } = range.value;
  return value === '' || (Number(value) >= min && Number(value) <= max) || t('rules.range', { min, max });
}
function checkRise(value: string): true | string {
  const highest = fastest.value ?? Infinity;
  if (value === '' || (Number(value) > 0 && Number(value) <= highest)) return true;
  return fastest.value === undefined ? t('rules.positive') : t('rules.positiveUpTo', { max: fastest.value });
}

const toLimit = (value: string): number | null => (value === '' ? null : Number(value));

async function save(max: number | null, maxRise: number | null): Promise<void> {
  const { device, capability } = props;
  const body = { max, ...(capability.kind === 'level' && { maxRise }) };
  const done = await run(async () => devices.accept(await api.devices.limit(device.id, capability.key, body)));
  if (done) open.value = false;
}

const submit = () => (valid.value ? save(toLimit(form.max), toLimit(form.maxRise)) : undefined);
</script>

<template>
  <AppDialog
    v-model="open"
    :title="t('limits.edit', { name: capability.name })"
    :persistent="busy"
    @after-leave="error = undefined"
  >
    <v-form id="limits" v-model="valid" @submit.prevent="submit">
      <LabeledField v-slot="{ id }" :label="t('limits.max')">
        <v-text-field
          :id="id"
          v-model="form.max"
          :rules="[checkMax]"
          :placeholder="String(range.max)"
          :suffix="unit"
          type="number"
          step="any"
          autofocus
        />
      </LabeledField>
      <LabeledField v-if="capability.kind === 'level'" v-slot="{ id }" :label="t('limits.maxRise')">
        <v-text-field
          :id="id"
          v-model="form.maxRise"
          :rules="[checkRise]"
          :placeholder="fastest === undefined ? t('limits.free') : String(fastest)"
          :suffix="`${unit}/s`"
          type="number"
          step="any"
        />
      </LabeledField>
    </v-form>
    <v-alert v-if="error" type="error" :text="error" />
    <template #actions>
      <v-btn v-if="current" :disabled="busy" class="mr-auto" @click="save(null, null)">{{ t('limits.remove') }}</v-btn>
      <v-btn :disabled="busy" @click="open = false">{{ t('common.cancel') }}</v-btn>
      <v-btn type="submit" form="limits" color="primary" :loading="busy">{{ t('common.save') }}</v-btn>
    </template>
  </AppDialog>
</template>
