<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  newCeiling,
  sensitivityChoices,
  type CeilingDraft,
  type GrantField,
  type GrantForm,
} from '../../access/grant.ts';
import { icons } from '../../brand/icons.ts';
import { useRules } from '../../composables/rules.ts';
import { ceilingRange, isNumeric, type NumericCapability } from '../../devices/capabilities.ts';
import { useDevicesStore } from '../../stores/devices.ts';
import { useSessionStore } from '../../stores/session.ts';
import CheckItem from '../CheckItem.vue';
import LabeledField from '../LabeledField.vue';

/** How far an account or an access token may go: devices, sensitivity, ceilings, expiry. In a `v-form`. */
const props = defineProps<{
  readonly?: boolean;
  /** What the server refused, and the part it is about. */
  error?: string | undefined;
  field?: GrantField | undefined;
}>();
const form = defineModel<GrantForm>({ required: true });

const { t } = useI18n();
const rules = useRules();
const session = useSessionStore();
const devices = useDevicesStore();

const errorOf = (field: GrantField) => (props.field === field ? props.error : undefined);

const isHeld = (id: string) => session.restrictions.devices?.includes(id) ?? true;
/** An id is all that is left of a device that was removed. */
const nameOf = (id: string) => devices.summaries?.get(id)?.name ?? id;

const scopes = computed(() => [
  { value: 'all', title: t('access.all'), props: { disabled: session.restrictions.devices !== null } },
  { value: 'chosen', title: t('access.chosen') },
]);
const deviceIds = computed(() => {
  const known = [...(devices.summaries?.keys() ?? [])].filter(isHeld);
  return [...known, ...form.value.devices.filter((id) => !known.includes(id))];
});
function giveDevice(id: string, isGiven: boolean): void {
  const others = form.value.devices.filter((other) => other !== id);
  form.value.devices = isGiven ? [...others, id] : others;
}

const sensitivities = computed(() =>
  sensitivityChoices(session.restrictions.maxSensitivity, form.value.maxSensitivity).map((value) => ({
    value,
    title: value === null ? t('access.anySensitivity') : t(`adjust.sensitivities.${value}`),
  })),
);

function limitableOf(id: string): NumericCapability[] {
  return devices.descriptions.get(id)?.capabilities.filter(isNumeric) ?? [];
}
const capabilityOf = ({ device, capability }: CeilingDraft) =>
  limitableOf(device).find(({ key }) => key === capability);

/** What can still get a ceiling, besides the one being chosen: one per capability. */
function freeOf(id: string, draft?: CeilingDraft): NumericCapability[] {
  const isTaken = (key: string) =>
    form.value.ceilings.some((other) => other !== draft && other.device === id && other.capability === key);
  return limitableOf(id).filter(({ key }) => !isTaken(key));
}
const targetsOf = (draft?: CeilingDraft) =>
  deviceIds.value
    .filter((id) => form.value.scope === 'all' || form.value.devices.includes(id))
    .filter((id) => freeOf(id, draft).length > 0)
    .map((id) => ({ value: id, title: nameOf(id) }));

function chooseDevice(draft: CeilingDraft, id: string): void {
  const [only, ...others] = freeOf(id, draft);
  Object.assign(draft, { device: id, capability: only && others.length === 0 ? only.key : '' });
}
function removeCeiling({ id }: CeilingDraft): void {
  form.value.ceilings = form.value.ceilings.filter((other) => other.id !== id);
}

/** Within what the caller gets themselves: nobody can give more. What was already there may stay. */
function checkMax(draft: CeilingDraft, value: string): true | string {
  if (value === '') return t('rules.required');
  const { given } = draft;
  const max = Number(value);
  if (max === given?.max) return true;
  if (given?.dormant) return max < given.max || t('rules.atMost', { max: given.max });
  const capability = capabilityOf(draft);
  if (!capability) return true;
  const range = ceilingRange(capability);
  const highest = devices.accessTo(draft.device, draft.capability)?.max ?? range.max;
  return (max >= range.min && max <= highest) || t('rules.range', { min: range.min, max: highest });
}

const expiries = computed(() => [
  { value: false, title: t('access.never'), props: { disabled: session.expiresAt !== null } },
  { value: true, title: t('access.onDate') },
]);
</script>

<template>
  <div>
    <LabeledField v-slot="{ id }" :label="t('access.devices')">
      <v-select :id="id" v-model="form.scope" :items="scopes" :disabled="readonly" hide-details />
    </LabeledField>
    <div v-if="form.scope === 'chosen'" class="devices">
      <CheckItem
        v-for="id in deviceIds"
        :key="id"
        :model-value="form.devices.includes(id)"
        :label="nameOf(id)"
        :disabled="readonly || (!isHeld(id) && !form.devices.includes(id))"
        @update:model-value="(isGiven) => giveDevice(id, isGiven)"
      />
      <p v-if="deviceIds.length === 0" class="muted ma-0">{{ t('home.empty') }}</p>
    </div>
    <p v-if="errorOf('devices')" role="alert" class="problem">{{ errorOf('devices') }}</p>

    <LabeledField v-slot="{ id }" :label="t('access.maxSensitivity')" class="part">
      <v-select :id="id" v-model="form.maxSensitivity" :items="sensitivities" :disabled="readonly" hide-details />
    </LabeledField>

    <div class="part" role="group" :aria-label="t('access.ceilings')">
      <div class="muted">{{ t('access.ceilings') }}</div>
      <div v-for="draft in form.ceilings" :key="draft.id" class="ceiling">
        <div v-if="draft.given" class="ceiling__text">
          <div class="font-weight-bold">{{ capabilityOf(draft)?.name ?? draft.capability }}</div>
          <div class="muted metas">
            <span>{{ nameOf(draft.device) }}</span>
            <span v-if="draft.given.dormant" class="text-warning">{{ t('access.missing') }}</span>
          </div>
        </div>
        <template v-else>
          <v-select
            :model-value="draft.device || null"
            :items="targetsOf(draft)"
            :rules="[rules.chosen]"
            :placeholder="t('access.device')"
            :aria-label="t('access.device')"
            class="ceiling__choice"
            hide-details="auto"
            @update:model-value="(id: string) => chooseDevice(draft, id)"
          />
          <v-select
            :model-value="draft.capability || null"
            :items="freeOf(draft.device, draft)"
            item-value="key"
            item-title="name"
            :rules="[rules.chosen]"
            :placeholder="t('access.capability')"
            :aria-label="t('access.capability')"
            :disabled="draft.device === ''"
            class="ceiling__choice"
            hide-details="auto"
            @update:model-value="(key: string) => (draft.capability = key)"
          />
        </template>
        <v-text-field
          v-model="draft.max"
          :rules="[(value: string) => checkMax(draft, value)]"
          :suffix="capabilityOf(draft)?.unit"
          :aria-label="t('limits.max')"
          :disabled="readonly"
          type="number"
          step="any"
          class="ceiling__max"
          hide-details="auto"
        />
        <v-btn
          v-if="!readonly"
          :icon="icons.delete"
          :aria-label="t('limits.remove')"
          color="surface-variant"
          size="44"
          @click="removeCeiling(draft)"
        />
      </div>
      <p v-if="readonly && form.ceilings.length === 0" class="ma-0">–</p>
      <p v-if="errorOf('ceilings')" role="alert" class="problem">{{ errorOf('ceilings') }}</p>
      <v-btn
        v-if="!readonly"
        :prepend-icon="icons.add"
        :disabled="targetsOf().length === 0"
        class="add"
        @click="form.ceilings.push(newCeiling())"
      >
        {{ t('access.addCeiling') }}
      </v-btn>
    </div>

    <LabeledField v-slot="{ id }" :label="t('access.expiry')" class="part">
      <v-select :id="id" v-model="form.expires" :items="expiries" :disabled="readonly" hide-details />
    </LabeledField>
    <v-text-field
      v-if="form.expires"
      v-model="form.expiresAt"
      :rules="[rules.required]"
      :error-messages="errorOf('expiry')"
      :aria-label="t('access.date')"
      :disabled="readonly"
      type="datetime-local"
      max="9999-12-31T23:59"
      hide-details="auto"
      class="date"
    />
  </div>
</template>

<style scoped>
.part {
  margin-top: 16px;
}

.devices {
  padding-top: 6px;
}

.ceiling {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 8px 12px;
  margin-top: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgb(var(--v-theme-raised));
}

.ceiling__text {
  flex: 1 1 90px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.ceiling__choice {
  flex: 1 1 100%;
}

.ceiling__max {
  flex: 1 1 90px;
}

.metas {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
}

.add,
.date {
  margin-top: 8px;
}

.problem {
  margin: 6px 0 0;
  color: rgb(var(--v-theme-error));
  font-size: 13px;
}
</style>
