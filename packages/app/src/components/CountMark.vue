<script setup lang="ts">
/** How many things wait behind a navigation entry. Nothing for zero. `label` says it to those who do not see it. */
defineProps<{ count: number; label: string }>();
</script>

<template>
  <span v-if="count > 0" class="count">
    <span aria-hidden="true">{{ count > 99 ? '99+' : count }}</span>
    <span class="d-sr-only">{{ label }}</span>
  </span>
</template>

<style scoped>
.count {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 10px;
  background: rgb(var(--v-theme-primary));
  color: rgb(var(--v-theme-on-primary));
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  line-height: 1;
}
</style>
