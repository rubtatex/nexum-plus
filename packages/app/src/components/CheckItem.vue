<script setup lang="ts">
/** One box to tick in a list, as high as a finger. */
defineProps<{ label: string; disabled: boolean }>();
const checked = defineModel<boolean>({ required: true });
</script>

<template>
  <label class="item" :class="{ 'item--disabled': disabled }">
    <input v-model="checked" type="checkbox" :disabled="disabled" class="box" />
    <span class="text">{{ label }}</span>
  </label>
</template>

<style scoped>
.item {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 44px;
  cursor: pointer;
}

.item--disabled {
  cursor: default;
}

.item--disabled .text {
  opacity: 0.6;
}

.box {
  flex: none;
  width: 20px;
  height: 20px;
  margin: 0;
  accent-color: rgb(var(--v-theme-primary));
}

.text {
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
