<script setup lang="ts">
/** The box of a card. Dashed when what it shows cannot be reached. */
defineProps<{
  label?: string | undefined;
  /** Shown, and then the label too. */
  title?: string | undefined;
  off?: boolean;
}>();
</script>

<template>
  <section class="card" :class="{ 'card--off': off }" :aria-label="title ?? label">
    <h2 v-if="title" class="title">{{ title }}</h2>
    <slot />
  </section>
</template>

<style scoped>
.card {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
  padding: 18px;
  border: 1px solid transparent;
  border-radius: 12px;
  background: rgb(var(--v-theme-surface));
}

.card--off {
  border: 1px dashed rgb(var(--v-theme-outline));
  background: none;
}

.title {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  line-height: 1.25;
  overflow-wrap: anywhere;
}
</style>
