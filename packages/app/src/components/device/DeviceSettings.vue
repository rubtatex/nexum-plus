<script setup lang="ts">
import type { Capability, Device, TopicState } from '@nexumplus/core/api-types';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { ApiError } from '../../api/client.ts';
import { icons } from '../../brand/icons.ts';
import { useAction } from '../../composables/action.ts';
import { useFormat } from '../../composables/format.ts';
import { useRules } from '../../composables/rules.ts';
import { isNumeric, type NumericCapability } from '../../devices/capabilities.ts';
import { useDevicesStore } from '../../stores/devices.ts';
import { useIntegrationsStore } from '../../stores/integrations.ts';
import { useSessionStore } from '../../stores/session.ts';
import DeviceOutputs from '../audio/DeviceOutputs.vue';
import ConfirmDialog from '../ConfirmDialog.vue';
import LabeledField from '../LabeledField.vue';
import AdjustDialog from './AdjustDialog.vue';
import LimitDialog from './LimitDialog.vue';

const props = defineProps<{ device: Device; state: TopicState | undefined }>();

const { t } = useI18n();
const format = useFormat();
const rules = useRules();
const router = useRouter();
const session = useSessionStore();
const devices = useDevicesStore();
const integrations = useIntegrationsStore();

const name = ref(props.device.name);
const valid = ref(false);
const renaming = useAction();
watch(
  () => props.device.name,
  (next) => (name.value = next),
);
async function rename(): Promise<void> {
  if (!valid.value) return;
  await renaming.run(async () => {
    devices.accept(await session.api.devices.update(props.device.id, { name: name.value.trim() }));
  });
}

const limitable = computed(() => props.device.capabilities.filter(isNumeric));
const limited = ref<NumericCapability>();
const limiting = ref(false);
function editLimit(capability: NumericCapability): void {
  limited.value = capability;
  limiting.value = true;
}

const isUserLimit = ({ key }: NumericCapability) =>
  props.device.userLimits.some(({ capability }) => capability === key);
/** The limits in force, whoever set them. */
function describeLimit({ key, unit, max }: NumericCapability): string {
  const ceiling = props.state?.[`limit.${key}.max`];
  const rise = props.state?.[`limit.${key}.maxRise`];
  return [
    ...(typeof ceiling === 'number' ? [t('limits.maxIs', { value: format.quantity(ceiling, unit) })] : []),
    ...(typeof rise === 'number' ? [t('limits.riseIs', { value: `${format.quantity(rise, unit)}/s` })] : []),
  ].join(', ') || format.quantity(max, unit);
}

const adjustable = computed(() => props.device.capabilities.filter(({ isAdjustable }) => isAdjustable));
/** Then its settings are refused too. */
const isTooSensitive = ({ key }: Capability) =>
  devices.accessTo(props.device.id, key)?.refusal === 'sensitivity_too_high';
const adjusted = ref<Capability>();
const adjusting = ref(false);
function adjust(capability: Capability): void {
  adjusted.value = capability;
  adjusting.value = true;
}
const isAdjusted = ({ key }: Capability) => props.device.adjustments.some(({ capability }) => capability === key);
/** What is in force, whoever chose it. */
function describeSafety(capability: Capability): string {
  const { kind, safeValue, sensitivity } = capability;
  const text = (): string => {
    if (safeValue === null) return t('stop.stays');
    if (typeof safeValue === 'boolean') return safeValue ? t('device.on') : t('device.off');
    if (isNumeric(capability)) return format.quantity(Number(safeValue), capability.unit);
    const label = kind === 'choice' && capability.options.find(({ value }) => value === safeValue)?.label;
    return label || String(safeValue);
  };
  return [
    ...(kind === 'action' || kind === 'text' ? [] : [t('adjust.safeValueIs', { value: text() })]),
    t('adjust.sensitivityIs', { value: t(`adjust.sensitivities.${sensitivity}`) }),
  ].join(', ');
}

const locks = computed(() => props.device.capabilities.filter(({ isStopOptional }) => isStopOptional));
const atStop = computed(() => [
  { value: false, title: t('stop.opens') },
  { value: true, title: t('stop.stays') },
]);
/** Live while the device is there: someone else may change it. */
const isKept = (capability: string): boolean => {
  const live = props.state?.[`kept.${capability}`];
  return typeof live === 'boolean' ? live : props.device.keptAtStop.includes(capability);
};
const setting = useAction();
const setStop = (capability: string, keep: boolean) =>
  setting.run(async () => devices.accept(await session.api.devices.setStop(props.device.id, capability, { keep })));

const removing = ref(false);
const removingEntry = ref(false);
const siblings = computed(() => devices.list.filter(({ entry }) => entry === props.device.entry));

async function remove(): Promise<void> {
  try {
    await session.api.devices.delete(props.device.id);
  } catch (error) {
    const isShared = error instanceof ApiError && error.code === 'device_in_use';
    if (!isShared || !session.can('integrations.manage')) throw error;
    // Its entry would bring it back: the entry has to go, and all its devices with it.
    removingEntry.value = true;
    return;
  }
  await router.replace({ name: 'devices' });
}

async function removeEntry(): Promise<void> {
  await integrations.removeEntry(props.device.entry);
  await router.replace({ name: 'devices' });
}
</script>

<template>
  <div class="settings">
    <v-card class="card">
      <v-form v-model="valid" @submit.prevent="rename">
        <LabeledField v-slot="{ id }" :label="t('fields.name')">
          <div class="rename">
            <v-text-field :id="id" v-model="name" :rules="[rules.required]" maxlength="64" autocomplete="off" />
            <v-btn type="submit" :disabled="name.trim() === device.name" :loading="renaming.busy.value" height="48">
              {{ t('device.rename') }}
            </v-btn>
          </div>
        </LabeledField>
      </v-form>
      <v-alert v-if="renaming.error.value" type="error" :text="renaming.error.value" />
    </v-card>

    <v-card v-if="limitable.length > 0" class="card">
      <h2 class="card-title">{{ t('limits.title') }}</h2>
      <div v-for="capability in limitable" :key="capability.key" class="limit">
        <div class="limit__text">
          <div class="font-weight-bold">{{ capability.name }}</div>
          <div class="muted" :class="{ 'limit--user': isUserLimit(capability) }">{{ describeLimit(capability) }}</div>
        </div>
        <v-btn
          color="surface-variant"
          :aria-label="t('limits.edit', { name: capability.name })"
          @click="editLimit(capability)"
        >
          {{ t('common.edit') }}
        </v-btn>
      </div>
    </v-card>

    <v-card v-if="adjustable.length > 0" class="card">
      <h2 class="card-title">{{ t('adjust.title') }}</h2>
      <div v-for="capability in adjustable" :key="capability.key" class="limit">
        <div class="limit__text">
          <div class="font-weight-bold">{{ capability.name }}</div>
          <div class="muted" :class="{ 'limit--user': isAdjusted(capability) }">{{ describeSafety(capability) }}</div>
        </div>
        <v-btn
          color="surface-variant"
          :disabled="isTooSensitive(capability)"
          :aria-label="t('adjust.edit', { name: capability.name })"
          @click="adjust(capability)"
        >
          {{ t('common.edit') }}
        </v-btn>
      </div>
    </v-card>

    <v-card v-if="locks.length > 0" class="card">
      <h2 class="card-title">{{ t('stop.setting') }}</h2>
      <LabeledField v-for="{ key, name: lock } in locks" :key="key" v-slot="{ id }" :label="lock">
        <v-select
          :id="id"
          :model-value="isKept(key)"
          :items="atStop"
          :disabled="setting.busy.value"
          hide-details
          @update:model-value="(keep: boolean) => setStop(key, keep)"
        />
      </LabeledField>
      <v-alert v-if="setting.error.value" type="error" :text="setting.error.value" />
    </v-card>

    <v-card v-if="device.audio" class="card">
      <h2 class="card-title">{{ t('audio.title') }}</h2>
      <DeviceOutputs :device="device" :label="t('audio.outputs')" />
    </v-card>

    <v-btn color="danger" :prepend-icon="icons.delete" class="align-self-start" @click="removing = true">
      {{ t('device.remove') }}
    </v-btn>

    <LimitDialog v-if="limited" :key="limited.key" v-model="limiting" :device="device" :capability="limited" />
    <AdjustDialog v-if="adjusted" :key="adjusted.key" v-model="adjusting" :device="device" :capability="adjusted" />
    <ConfirmDialog
      v-model="removing"
      :title="t('device.removeTitle', { name: device.name })"
      :confirm-label="t('device.remove')"
      :action="remove"
    />
    <ConfirmDialog
      v-model="removingEntry"
      :title="t('device.removeTogether', siblings.length)"
      :confirm-label="t('device.removeAll', siblings.length)"
      :action="removeEntry"
    >
      <ul class="siblings">
        <li v-for="sibling in siblings" :key="sibling.id">{{ sibling.name }}</li>
      </ul>
    </ConfirmDialog>
  </div>
</template>

<style scoped>
.settings {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px;
}

.rename {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.limit {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 10px;
  background: rgb(var(--v-theme-raised));
}

.limit__text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

/* Someone lowered it. */
.limit--user {
  color: rgb(var(--v-theme-accent));
}

.siblings {
  margin: 0;
  padding-left: 20px;
  overflow-wrap: anywhere;
}
</style>
