<script setup lang="ts">
import type { KeyedSection } from '../../dashboards/layout.ts';
import CardView from '../cards/CardView.vue';
import CardGrid from './CardGrid.vue';

/** A dashboard as it is looked at. */
defineProps<{ sections: readonly KeyedSection[] }>();
</script>

<template>
  <div class="sections">
    <section v-for="{ key, title, cards } in sections" :key="key" :aria-label="title || undefined">
      <h2 v-if="title" class="card-title title">{{ title }}</h2>
      <CardGrid>
        <div v-for="{ key: card, card: content } in cards" :key="card" class="cell" :class="{ wide: content.size === 'wide' }">
          <CardView :card="content" />
        </div>
      </CardGrid>
    </section>
  </div>
</template>

<style scoped>
.sections {
  display: flex;
  flex-direction: column;
  gap: 26px;
}

.title {
  margin-bottom: 12px;
  overflow-wrap: anywhere;
}

.cell {
  min-width: 0;
}
</style>
