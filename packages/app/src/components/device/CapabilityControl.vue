<script setup lang="ts">
import type { Capability, Scalar } from '@nexumplus/core/api-types';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import type { DevicePanel } from '../../composables/device-panel.ts';
import { useQuestion } from '../../composables/question.ts';
import { isNumeric, needsConfirmation } from '../../devices/capabilities.ts';
import { useDrive } from '../../devices/drive.ts';
import ConfirmDialog from '../ConfirmDialog.vue';
import LabeledField from '../LabeledField.vue';
import DurationField from './DurationField.vue';
import LevelControl from './LevelControl.vue';
import RangeControl from './RangeControl.vue';
import RefusalMark from './RefusalMark.vue';

/** The control of one capability, chosen by its kind alone. */
const props = defineProps<{ capability: Capability; panel: DevicePanel }>();

const { t } = useI18n();
const ask = useQuestion();

const disabled = computed(() => props.panel.disabled);
/** What the caller may do with it. Until it is known, nothing. */
const access = computed(() => props.panel.accessTo(props.capability.key));
const read = (name: string): Scalar => props.panel.state?.[name] ?? null;
const value = computed(() => read(`capability.${props.capability.key}`));
const level = computed(() => (typeof value.value === 'number' ? value.value : null));
const limit = computed(() => {
  if (typeof access.value?.max === 'number') return access.value.max;
  return isNumeric(props.capability) ? props.capability.max : 0;
});
const limitFrom = computed(() => access.value?.maxFrom ?? 'device');
const refused = computed(() => access.value?.refusal !== null);
const inactive = computed(() => disabled.value || refused.value);
/** Unless it is already said of the whole device. */
const refusal = computed(() => (props.panel.refused ? undefined : (access.value?.refusal ?? undefined)));

const { target, busy, drive, cancel } = useDrive({
  value: () => value.value,
  maxRise: () => {
    const rise = read(`limit.${props.capability.key}.maxRise`);
    return typeof rise === 'number' ? rise : null;
  },
  send: (next, durationMs) => props.panel.send(props.capability.key, next, durationMs),
  onError: (error) => props.panel.note(error),
});
const numericTarget = computed(() => (typeof target.value === 'number' ? target.value : undefined));
watch(inactive, (isInactive) => {
  if (!isInactive) return;
  cancel();
  asking.value = false;
});

const range = 'duration' in props.capability ? props.capability.duration : undefined;
const duration = ref(range?.default ?? 0);
const durationMs = computed(() => (range ? duration.value : undefined));

const asking = ref(false);
const asked = ref<Scalar>(null);
const isAskedFirst = (next: Scalar) => needsConfirmation(props.capability, target.value ?? value.value, next);

function request(next: Scalar): void {
  if (!isAskedFirst(next)) {
    drive(next, durationMs.value);
    return;
  }
  asked.value = next;
  asking.value = true;
}

/** During a gesture, only what does not have to be asked first leaves. */
function follow(next: number): void {
  if (!isAskedFirst(next)) drive(next, durationMs.value);
}
function settle(next: number): void {
  if (isAskedFirst(next)) request(next);
}

const question = computed(() => ask(props.capability, asked.value));

const draft = ref<string>();
function sendText(): void {
  request(draft.value ?? String(value.value ?? ''));
  draft.value = undefined;
}
</script>

<template>
  <LevelControl
    v-if="capability.kind === 'level'"
    :capability="capability"
    :value="level"
    :target="numericTarget"
    :limit="limit"
    :limit-from="limitFrom"
    :disabled="disabled"
    :refused="refused"
    @change="follow"
    @release="settle"
  >
    <RefusalMark v-if="refusal" :refusal="refusal" />
  </LevelControl>

  <template v-else-if="capability.kind === 'position'">
    <RangeControl
      :capability="capability"
      :value="level"
      :target="numericTarget"
      :limit="limit"
      :limit-from="limitFrom"
      :disabled="inactive"
      @change="follow"
      @release="settle"
    />
    <DurationField v-model="duration" :range="capability.duration" :disabled="inactive" />
  </template>

  <RangeControl
    v-else-if="capability.kind === 'number'"
    :capability="capability"
    :value="level"
    :target="numericTarget"
    :limit="limit"
    :limit-from="limitFrom"
    :disabled="inactive"
    @change="follow"
    @release="settle"
  />

  <div v-else-if="capability.kind === 'toggle'" class="line">
    <span :class="{ 'text-disabled': disabled }">{{ capability.name }}</span>
    <v-switch
      :model-value="value === true"
      :indeterminate="value === null && !inactive"
      :disabled="inactive"
      :loading="busy"
      :aria-label="capability.name"
      color="primary"
      hide-details
      class="switch"
      @update:model-value="request(value !== true)"
    />
  </div>

  <LabeledField v-else-if="capability.kind === 'choice'" v-slot="{ id }" :label="capability.name">
    <v-select
      :id="id"
      :model-value="target ?? value"
      :items="capability.options"
      item-title="label"
      :disabled="inactive"
      hide-details
      @update:model-value="(next: Scalar) => request(next)"
    />
  </LabeledField>

  <form v-else-if="capability.kind === 'text'" @submit.prevent="sendText">
    <LabeledField v-slot="{ id }" :label="capability.name">
      <div class="text">
        <v-text-field
          :id="id"
          :model-value="draft ?? target ?? value ?? ''"
          :maxlength="capability.maxLength"
          :disabled="inactive"
          autocomplete="off"
          hide-details
          @update:model-value="(next: string) => (draft = next)"
        />
        <v-btn
          type="submit"
          :icon="icons.send"
          :disabled="inactive"
          :loading="busy"
          :aria-label="t('device.send', { name: capability.name })"
          size="44"
        />
      </div>
    </LabeledField>
  </form>

  <div v-else class="action">
    <v-btn :disabled="inactive" :loading="busy" class="action__button" @click="request(null)">
      {{ capability.name }}
    </v-btn>
    <DurationField
      v-if="capability.duration"
      v-model="duration"
      :range="capability.duration"
      :disabled="inactive"
      class="action__duration"
    />
    <RefusalMark v-if="refusal" :refusal="refusal" class="action__refusal" />
  </div>

  <RefusalMark v-if="refusal && capability.kind !== 'level' && capability.kind !== 'action'" :refusal="refusal" />

  <ConfirmDialog
    v-if="capability.sensitivity === 'critical'"
    v-model="asking"
    :title="question.title"
    :confirm-label="question.button"
    :action="() => drive(asked, durationMs)"
    reversible
  />
</template>

<style scoped>
.line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 44px;
}

.switch {
  flex: none;
}

.text {
  display: flex;
  align-items: center;
  gap: 8px;
}

.action {
  display: flex;
  flex: 1 1 160px;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 8px;
}

.action__button {
  flex: 1;
  height: auto;
  min-width: 0;
  padding-block: 8px;
  white-space: normal;
}

.action__refusal {
  flex-basis: 100%;
}

.action__duration {
  flex: 0 1 112px;
}
</style>
