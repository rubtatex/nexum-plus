<script setup lang="ts">
import type { DashboardCard } from '@nexumplus/core/api-types';
import { DASHBOARD_LIMITS } from '@nexumplus/core/api-limits';
import { computed, nextTick, provide, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useErrorText } from '../../composables/action.ts';
import { useCardName } from '../../composables/card-name.ts';
import { FROZEN } from '../../composables/device-panel.ts';
import type { LayoutEditor } from '../../dashboards/editor.ts';
import {
  addCard,
  canMoveCard,
  changeCard,
  hasItems,
  hasRoom,
  moveCard,
  moveSection,
  newSection,
  presentSections,
  removeCard,
  removeSection,
  sendCard,
  setSectionTitle,
  type ItemsCard,
  type KeyedCard,
  type KeyedSection,
} from '../../dashboards/layout.ts';
import { useAutomations } from '../../stores/automations.ts';
import { useDevicesStore } from '../../stores/devices.ts';
import CardDialog from './CardDialog.vue';
import CardEditor from './CardEditor.vue';
import CardGrid from './CardGrid.vue';

/** A dashboard being arranged. Nothing is sent before "Save", and no command can leave from its cards. */
const props = defineProps<{ editor: LayoutEditor }>();
const emit = defineEmits<{ cancel: [] }>();

const { t } = useI18n();
const errorText = useErrorText();
const devices = useDevicesStore();
// To name them, and to choose one.
useAutomations();
const cardName = useCardName();
const root = useTemplateRef<HTMLElement>('root');
provide(FROZEN, ref(true));

const sections = computed(() => props.editor.draft);
const isLocked = computed(() => props.editor.busy);
const present = computed(() => {
  const cards = presentSections(sections.value, (id) => devices.isShown(id)).flatMap((section) => section.cards);
  return new Map(cards.map(({ key, card }) => [key, card]));
});

const nameOf = ({ title }: KeyedSection, index: number) => title.trim() || t('dashboards.sectionNumber', { number: index + 1 });
const others = (section: KeyedSection) =>
  sections.value
    .map((other, index) => ({ key: other.key, name: nameOf(other, index), cards: other.cards }))
    .filter(({ key, cards }) => key !== section.key && cards.length < DASHBOARD_LIMITS.cardsPerSection);

const problem = computed(() => props.editor.error && errorText(props.editor.error));
function problemOf(section: string, card?: KeyedCard): string | undefined {
  const { place } = props.editor;
  if (place?.section !== section || place.card !== card?.key) return undefined;
  const item = card && place.item !== undefined && hasItems(card.card) ? card.card.items[place.item] : undefined;
  return item ? `${cardName.device(item.device)}, ${cardName.part(item)}\u00A0: ${problem.value}` : problem.value;
}
watch(
  () => props.editor.place,
  async (place) => {
    if (!place) return;
    await nextTick();
    const selector = place.card === undefined ? `[data-section="${CSS.escape(place.section)}"]` : `[data-card="${CSS.escape(place.card)}"]`;
    root.value?.querySelector(selector)?.scrollIntoView({ block: 'nearest' });
  },
);

/** What moved stays under the eye and under the keyboard. */
async function follow(selector: string, by: -1 | 1): Promise<void> {
  await nextTick();
  const moved = root.value?.querySelector<HTMLElement>(selector);
  const button = (direction: number) => moved?.querySelector<HTMLButtonElement>(`[data-move="${direction}"]:not(:disabled)`);
  (button(by) ?? button(-by))?.focus({ preventScroll: true });
  moved?.scrollIntoView({ block: 'nearest' });
}

function move(key: string, by: -1 | 1): void {
  props.editor.change(moveCard(sections.value, key, by));
  void follow(`[data-card="${CSS.escape(key)}"]`, by);
}
function moveWhole(key: string, by: -1 | 1): void {
  props.editor.change(moveSection(sections.value, key, by));
  void follow(`[data-section="${CSS.escape(key)}"] > .head`, by);
}
function send(key: string, section: string): void {
  props.editor.change(sendCard(sections.value, key, section));
  void follow(`[data-card="${CSS.escape(key)}"]`, -1);
}

async function appendSection(): Promise<void> {
  const section = newSection();
  props.editor.change([...sections.value, section]);
  await nextTick();
  root.value?.querySelector<HTMLInputElement>(`[data-section="${CSS.escape(section.key)}"] input`)?.focus();
}

// --- The dialog that makes a card, or changes what one shows

const isChoosing = ref(false);
const changed = shallowRef<{ key: string; card: ItemsCard }>();
const target = ref('');
function choose(section: string): void {
  changed.value = undefined;
  target.value = section;
  isChoosing.value = true;
}
function edit(key: string, card: DashboardCard): void {
  if (card.type !== 'controls' && card.type !== 'values') return;
  changed.value = { key, card };
  isChoosing.value = true;
}
function accept(card: DashboardCard): void {
  const { editor } = props;
  editor.change(changed.value ? changeCard(sections.value, changed.value.key, card) : addCard(sections.value, target.value, card));
}
</script>

<template>
  <div ref="root" class="editor">
    <section
      v-for="(section, index) in sections"
      :key="section.key"
      class="section"
      :data-section="section.key"
      :aria-label="nameOf(section, index)"
    >
      <div class="head">
        <v-text-field
          :model-value="section.title"
          :placeholder="t('dashboards.sectionTitle')"
          :aria-label="t('dashboards.sectionTitle')"
          :maxlength="DASHBOARD_LIMITS.titleLength"
          :disabled="isLocked"
          autocomplete="off"
          hide-details
          @update:model-value="(title: string) => editor.change(setSectionTitle(sections, section.key, title))"
        />
        <v-btn
          :icon="icons.up"
          :disabled="isLocked || index === 0"
          :aria-label="t('dashboards.moveUp', { name: nameOf(section, index) })"
          data-move="-1"
          size="44"
          @click="moveWhole(section.key, -1)"
        />
        <v-btn
          :icon="icons.down"
          :disabled="isLocked || index === sections.length - 1"
          :aria-label="t('dashboards.moveDown', { name: nameOf(section, index) })"
          data-move="1"
          size="44"
          @click="moveWhole(section.key, 1)"
        />
        <v-btn
          :icon="icons.delete"
          :disabled="isLocked"
          :aria-label="t('dashboards.removeCard', { name: nameOf(section, index) })"
          size="44"
          @click="editor.change(removeSection(sections, section.key))"
        />
      </div>
      <v-alert v-if="problemOf(section.key)" type="error" :text="problemOf(section.key)" />
      <CardGrid v-if="section.cards.length > 0">
        <CardEditor
          v-for="{ key, card } in section.cards"
          :key="key"
          :data-card="key"
          :class="{ wide: card.size === 'wide' }"
          :card="card"
          :present="present.get(key)"
          :can-move-up="canMoveCard(sections, key, -1)"
          :can-move-down="canMoveCard(sections, key, 1)"
          :sections="others(section)"
          :error="problemOf(section.key, { key, card })"
          :disabled="isLocked"
          @move="(by) => move(key, by)"
          @send="(other) => send(key, other)"
          @change="(next) => editor.change(changeCard(sections, key, next))"
          @edit="edit(key, card)"
          @remove="editor.change(removeCard(sections, key))"
        />
      </CardGrid>
      <v-btn
        :prepend-icon="icons.add"
        :disabled="isLocked || !hasRoom(sections, section)"
        class="align-self-start"
        @click="choose(section.key)"
      >
        {{ t('dashboards.addCard') }}
      </v-btn>
    </section>

    <div class="bar">
      <div v-if="editor.isGone" role="alert" class="notice">{{ t('errors.unknown_dashboard') }}</div>
      <div v-else-if="editor.theirs" role="alert" class="notice">
        <span class="notice__text">{{ t('errors.layout_changed') }}</span>
        <v-btn @click="editor.takeTheirs">{{ t('dashboards.takeTheirs') }}</v-btn>
        <v-btn @click="editor.keepMine">{{ t('dashboards.keepMine') }}</v-btn>
      </div>
      <v-alert v-else-if="problem && !editor.place" type="error" :text="problem" />
      <div class="actions">
        <v-btn
          :prepend-icon="icons.add"
          :disabled="isLocked || sections.length >= DASHBOARD_LIMITS.sections"
          class="mr-auto"
          @click="appendSection"
        >
          {{ t('dashboards.section') }}
        </v-btn>
        <v-btn :disabled="isLocked" @click="emit('cancel')">{{ t('common.cancel') }}</v-btn>
        <v-btn
          color="primary"
          :loading="editor.busy"
          :disabled="editor.isGone || editor.theirs !== undefined"
          @click="editor.save"
        >
          {{ t('common.save') }}
        </v-btn>
      </div>
    </div>

    <CardDialog v-model="isChoosing" :card="changed?.card" @done="accept" />
  </div>
</template>

<style scoped>
.editor {
  display: flex;
  flex-direction: column;
  gap: 26px;
}

.section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* What is brought into view stays clear of the title and of the bar. */
.section,
.section :deep([data-card]) {
  scroll-margin-block: 100px;
}

.head {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* At hand wherever one is on the page, above the bar of a phone. */
.bar {
  position: sticky;
  z-index: 2;
  bottom: calc(var(--v-layout-bottom, 0px) + 12px);
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px;
  border: 1px solid rgb(var(--v-theme-outline));
  border-radius: 14px;
  background: rgb(var(--v-theme-surface));
}

.actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

.notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: rgb(var(--v-theme-warning));
  font-weight: 600;
}

.notice__text {
  flex: 1 1 200px;
}
</style>
