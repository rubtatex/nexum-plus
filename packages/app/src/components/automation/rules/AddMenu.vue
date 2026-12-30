<script setup lang="ts">
import { icons } from '../../../brand/icons.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';

/** Adds one of several kinds of things. */
defineProps<{ label: string; choices: readonly { value: string; title: string; icon: string }[] }>();
const emit = defineEmits<{ choose: [value: string] }>();
const rules = useRuleEditor();
</script>

<template>
  <v-menu location="bottom start" offset="4" min-width="220" max-height="min(70vh, 480px)">
    <template #activator="{ props: menu }">
      <v-btn v-bind="menu" :prepend-icon="icons.add" :disabled="rules.locked" color="raised" class="align-self-start">{{ label }}</v-btn>
    </template>
    <v-list>
      <v-list-item v-for="{ value, title, icon } in choices" :key="value" :prepend-icon="icon" :title="title" @click="emit('choose', value)" />
    </v-list>
  </v-menu>
</template>
