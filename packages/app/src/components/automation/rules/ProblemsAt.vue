<script setup lang="ts">
import { useProblemsAt } from '../../../composables/rule-editor.ts';
import ProblemLine from '../ProblemLine.vue';

/** What is wrong at one place of the content. */
const props = defineProps<{ path: string }>();
const problems = useProblemsAt(() => props.path);
</script>

<template>
  <ProblemLine v-for="({ severity, text, detail }, index) in problems" :key="index" :severity="severity" :text="text" :detail="detail" />
</template>
