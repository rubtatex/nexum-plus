<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { icons } from '../brand/icons.ts';
import { chooseLanguage, LANGUAGES } from '../plugins/i18n.ts';

const { locale } = useI18n();
</script>

<template>
  <v-list-item
    v-for="{ code, name } in LANGUAGES"
    :key="code"
    :title="name"
    :lang="code"
    :aria-current="code === locale || undefined"
    @click="chooseLanguage(code)"
  >
    <template #append>
      <v-icon v-if="code === locale" :icon="icons.selected" color="accent" size="16" />
    </template>
  </v-list-item>
</template>
