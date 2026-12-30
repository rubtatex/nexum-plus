<script setup lang="ts">
import { brand } from './brand.ts';

defineProps<{ size: number }>();
</script>

<template>
  <span class="wordmark" :style="{ fontSize: `${size}px` }">{{ brand.name }}</span>
</template>

<style scoped>
.wordmark {
  font-family: 'Bowlby One', 'Arial Black', sans-serif;
  font-weight: 400;
  line-height: 1;
  white-space: nowrap;
}
</style>
