<script setup lang="ts">
import { useId } from 'vue';

/** A visible label above its field, which receives the `id` the label points to. */
defineProps<{ label: string }>();
const id = useId();
</script>

<template>
  <div class="field">
    <label :for="id" class="muted label">{{ label }}</label>
    <slot :id="id" />
  </div>
</template>

<style scoped>
/* Keeps a validation message clear of the next label. */
.field:not(:last-child) {
  margin-bottom: 6px;
}

.label {
  display: block;
  margin-bottom: 6px;
}
</style>
