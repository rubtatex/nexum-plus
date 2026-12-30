<script setup lang="ts">
import type { DashboardCard } from '@nexumplus/core/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useCardName } from '../../composables/card-name.ts';
import { hasItems, partOf } from '../../dashboards/layout.ts';
import CardView from '../cards/CardView.vue';
import MoreMenu from '../MoreMenu.vue';

/** A card being arranged: its tools, and under them the card as it will be, which does nothing meanwhile. */
const props = defineProps<{
  card: DashboardCard;
  /** What can be drawn of it, or undefined when all of it is gone. */
  present: DashboardCard | undefined;
  canMoveUp: boolean;
  canMoveDown: boolean;
  /** Other sections it can go to. */
  sections: readonly { key: string; name: string }[];
  error?: string | undefined;
  disabled: boolean;
}>();
const emit = defineEmits<{ move: [by: -1 | 1]; send: [section: string]; change: [card: DashboardCard]; edit: []; remove: [] }>();

const { t } = useI18n();
const nameOf = useCardName();
const name = computed(() => nameOf.card(props.card));
const isWide = computed(() => props.card.size === 'wide');

/** What of it is not there, with what is left of its name. */
const gone = computed(() => {
  const { card } = props;
  if (hasItems(card)) {
    return card.items.flatMap((item, index) =>
      item.missing ? [{ index, name: `${nameOf.device(item.device)}, ${nameOf.part(item)}`, missing: item.missing }] : [],
    );
  }
  return card.missing ? [{ index: undefined, name: name.value, missing: card.missing }] : [];
});

function removeGone(index: number | undefined): void {
  const { card } = props;
  if (index === undefined || !hasItems(card) || card.items.length === 1) return emit('remove');
  emit('change', { ...card, items: card.items.filter((_item, other) => other !== index) } as DashboardCard);
}
</script>

<template>
  <div class="arranged" role="group" :aria-label="name">
    <div class="tools">
      <v-btn
        :icon="icons.up"
        :disabled="disabled || !canMoveUp"
        :aria-label="t('dashboards.moveUp', { name })"
        data-move="-1"
        size="44"
        @click="emit('move', -1)"
      />
      <v-btn
        :icon="icons.down"
        :disabled="disabled || !canMoveDown"
        :aria-label="t('dashboards.moveDown', { name })"
        data-move="1"
        size="44"
        @click="emit('move', 1)"
      />
      <v-btn
        :icon="isWide ? icons.narrow : icons.widen"
        :disabled="disabled"
        :aria-label="t('dashboards.wide', { name })"
        :aria-pressed="isWide"
        :class="{ 'tool--on': isWide }"
        size="44"
        @click="emit('change', { ...card, size: isWide ? 'normal' : 'wide' })"
      />
      <MoreMenu :label="t('dashboards.cardActions', { name })" :disabled="disabled" class="ml-auto">
        <v-list-item v-if="hasItems(card)" :prepend-icon="icons.edit" :title="t('common.edit')" @click="emit('edit')" />
        <v-list-item
          v-for="section in sections"
          :key="section.key"
          :prepend-icon="icons.target"
          :title="t('dashboards.sendTo', { name: section.name })"
          @click="emit('send', section.key)"
        />
        <v-list-item :prepend-icon="icons.delete" :title="t('common.remove')" @click="emit('remove')" />
      </MoreMenu>
    </div>
    <v-alert v-if="error" type="error" :text="error" />
    <ul v-if="gone.length > 0" class="gone">
      <li v-for="lost in gone" :key="lost.index ?? 'card'" class="lost">
        <div class="lost__text">
          <div class="font-weight-bold">{{ lost.name }}</div>
          <div class="muted text-warning">{{ t(`dashboards.missing.${lost.missing}`) }}</div>
        </div>
        <v-btn :disabled="disabled" :aria-label="t('dashboards.removeCard', { name: lost.name })" @click="removeGone(lost.index)">
          {{ t('common.remove') }}
        </v-btn>
      </li>
    </ul>
    <div v-if="present" class="preview" inert>
      <CardView :key="hasItems(present) ? present.items.map((item) => `${item.device}.${partOf(item)}`).join(' ') : ''" :card="present" />
    </div>
  </div>
</template>

<style scoped>
.arranged {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  border: 1px solid rgb(var(--v-theme-outline));
  border-radius: 16px;
}

.tools {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* Enough to know the card by. Whole, a device would push the next one out of a phone. */
.preview {
  max-height: 300px;
  overflow: hidden;
  border-radius: 12px;
  mask-image: linear-gradient(#000 240px, transparent 300px);
}

.tool--on {
  color: rgb(var(--v-theme-accent)) !important;
}

.gone {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.lost {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 10px 14px;
  border: 1px dashed rgb(var(--v-theme-outline));
  border-radius: 12px;
}

.lost__text {
  flex: 1 1 120px;
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
