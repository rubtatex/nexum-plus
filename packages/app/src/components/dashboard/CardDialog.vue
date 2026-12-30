<script setup lang="ts">
import { DASHBOARD_LIMITS } from '@nexumplus/core/api-limits';
import type { DashboardCard } from '@nexumplus/core/api-types';
import { computed, reactive, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useCardName } from '../../composables/card-name.ts';
import { partOf, swap, type CardItem, type ItemsCard } from '../../dashboards/layout.ts';
import { devicesFor, itemsOf, kindsFor, toCard, type CardChoice, type CardKind } from '../../dashboards/picker.ts';
import { useAutomationsStore } from '../../stores/automations.ts';
import { useDevicesStore } from '../../stores/devices.ts';
import AppDialog from '../AppDialog.vue';
import CheckItem from '../CheckItem.vue';
import LabeledField from '../LabeledField.vue';

/** Makes a card out of what devices have, or changes what the given one shows. */
const props = defineProps<{ card: ItemsCard | undefined }>();
const emit = defineEmits<{ done: [card: DashboardCard] }>();
const open = defineModel<boolean>({ required: true });

const { t } = useI18n();
const devices = useDevicesStore();
const automations = useAutomationsStore();
const nameOf = useCardName();

const form = reactive<CardChoice>({ kind: 'device', device: '', brought: '', title: '', items: [], automation: '' });

const kinds = computed(() => kindsFor(devices.list, automations.list?.length ?? 0).map((value) => ({ value, title: t(`dashboards.kinds.${value}`) })));
const choices = computed(() =>
  form.kind === 'automation' ? [] : devicesFor(form.kind, devices.list).map(({ id }) => ({ value: id, title: nameOf.device(id) })),
);
const automationChoices = computed(() => automations.list?.map(({ id, name }) => ({ value: id, title: name })) ?? []);
const device = computed(() => devices.list.find(({ id }) => id === form.device));
const card = computed(() => toCard(form, props.card));

/** Nothing to choose when there is one only. */
function chooseDevice(id: string | undefined): void {
  form.device = id ?? (choices.value.length === 1 ? choices.value[0]!.value : '');
  const cards = device.value?.cards ?? [];
  form.brought = cards.length === 1 ? cards[0]!.key : '';
}
function chooseKind(kind: CardKind): void {
  form.kind = kind;
  form.items = [];
  form.automation = automationChoices.value.length === 1 ? automationChoices.value[0]!.value : '';
  chooseDevice(choices.value.some(({ value }) => value === form.device) ? form.device : undefined);
}

watch(open, (isOpen) => {
  if (!isOpen) return;
  form.title = props.card?.title ?? '';
  form.device = '';
  chooseKind(props.card?.type ?? 'device');
  form.items = [...(props.card?.items ?? [])];
  const first = props.card?.items.find((item) => devices.isShown(item.device));
  if (first) chooseDevice(first.device);
});

const idOf = (item: CardItem) => `${item.device} ${partOf(item)}`;
const offered = computed(() =>
  device.value && (form.kind === 'controls' || form.kind === 'values') ? itemsOf(form.kind, device.value) : [],
);
const isChosen = (item: CardItem) => form.items.some((other) => idOf(other) === idOf(item));
function pick(item: CardItem, isPicked: boolean): void {
  const rest = form.items.filter((other) => idOf(other) !== idOf(item));
  form.items = isPicked ? [...rest, item] : rest;
}

function submit(): void {
  if (!card.value) return;
  emit('done', card.value);
  open.value = false;
}
</script>

<template>
  <AppDialog v-model="open" :title="props.card ? t('common.edit') : t('dashboards.addCard')">
    <form id="card" class="form" @submit.prevent="submit">
      <LabeledField v-if="!props.card" v-slot="{ id }" :label="t('dashboards.kind')">
        <v-select :id="id" :model-value="form.kind" :items="kinds" hide-details @update:model-value="chooseKind" />
      </LabeledField>
      <LabeledField v-if="form.kind === 'automation'" v-slot="{ id }" :label="t('dashboards.kinds.automation')">
        <v-select :id="id" v-model="form.automation" :items="automationChoices" hide-details />
      </LabeledField>
      <LabeledField v-else v-slot="{ id }" :label="t('access.device')">
        <v-select :id="id" :model-value="form.device || null" :items="choices" hide-details @update:model-value="chooseDevice" />
      </LabeledField>
      <LabeledField v-if="form.kind === 'integration' && device" v-slot="{ id }" :label="t('dashboards.card')">
        <v-select
          :id="id"
          :model-value="form.brought || null"
          :items="device.cards"
          item-value="key"
          item-title="name"
          hide-details
          @update:model-value="(key: string) => (form.brought = key)"
        />
      </LabeledField>
      <div v-if="offered.length > 0" role="group" :aria-label="device && nameOf.device(device.id)" class="offered">
        <CheckItem
          v-for="item in offered"
          :key="idOf(item)"
          :model-value="isChosen(item)"
          :label="nameOf.part(item)"
          :disabled="!isChosen(item) && form.items.length >= DASHBOARD_LIMITS.items"
          @update:model-value="(isPicked) => pick(item, isPicked)"
        />
      </div>
      <template v-if="form.items.length > 0">
        <ol class="chosen" :aria-label="t('dashboards.order')">
          <li v-for="(item, index) in form.items" :key="idOf(item)" class="picked">
            <div class="picked__text">
              <div class="font-weight-bold">{{ nameOf.part(item) }}</div>
              <div class="muted">
                {{ nameOf.device(item.device) }}
                <span v-if="item.missing" class="text-warning">{{ t(`dashboards.missing.${item.missing}`) }}</span>
              </div>
            </div>
            <v-btn
              :icon="icons.up"
              :disabled="index === 0"
              :aria-label="t('dashboards.moveUp', { name: nameOf.part(item) })"
              color="surface-variant"
              size="44"
              @click="form.items = swap(form.items, index, -1)"
            />
            <v-btn
              :icon="icons.down"
              :disabled="index === form.items.length - 1"
              :aria-label="t('dashboards.moveDown', { name: nameOf.part(item) })"
              color="surface-variant"
              size="44"
              @click="form.items = swap(form.items, index, 1)"
            />
            <v-btn
              icon="$close"
              :aria-label="t('dashboards.removeCard', { name: nameOf.part(item) })"
              color="surface-variant"
              size="44"
              @click="pick(item, false)"
            />
          </li>
        </ol>
        <LabeledField v-slot="{ id }" :label="t('dashboards.optionalTitle')">
          <v-text-field :id="id" v-model="form.title" :maxlength="DASHBOARD_LIMITS.titleLength" autocomplete="off" hide-details />
        </LabeledField>
      </template>
    </form>
    <template #actions>
      <v-btn @click="open = false">{{ t('common.cancel') }}</v-btn>
      <v-btn type="submit" form="card" color="primary" :disabled="!card">
        {{ props.card ? t('dashboards.apply') : t('common.add') }}
      </v-btn>
    </template>
  </AppDialog>
</template>

<style scoped>
.form {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.offered {
  display: flex;
  flex-direction: column;
}

.chosen {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0 0 6px;
  padding: 0;
  list-style: none;
}

.picked {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 8px 8px 14px;
  border-radius: 10px;
  background: rgb(var(--v-theme-raised));
}

.picked__text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
