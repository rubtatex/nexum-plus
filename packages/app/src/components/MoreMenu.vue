<script setup lang="ts">
import { icons } from '../brand/icons.ts';

/** The secondary actions of a row, as list items in the slot. `plain` next to a title, where there is no row. */
defineProps<{ label: string; disabled?: boolean; plain?: boolean }>();
defineOptions({ inheritAttrs: false });
</script>

<template>
  <v-menu :location="plain ? 'bottom start' : 'bottom end'" offset="4" min-width="200">
    <template #activator="{ props }">
      <v-btn
        v-bind="{ ...$attrs, ...props }"
        :icon="icons.more"
        :aria-label="label"
        :disabled="disabled"
        :color="plain ? 'secondary' : 'surface-variant'"
        :variant="plain ? 'text' : 'flat'"
        size="44"
      />
    </template>
    <v-list><slot /></v-list>
  </v-menu>
</template>
