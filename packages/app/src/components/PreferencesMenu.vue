<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { icons } from '../brand/icons.ts';
import { useThemeChoice } from '../composables/theme.ts';
import LanguageItems from './LanguageItems.vue';

/** Where languages are already listed, their button would say it twice. */
defineProps<{ hideLanguage?: boolean }>();
const { t } = useI18n();
const { isDark, toggle } = useThemeChoice();
</script>

<template>
  <div class="d-flex ga-1">
    <v-btn
      :icon="isDark ? icons.toLight : icons.toDark"
      :aria-label="isDark ? t('preferences.useLight') : t('preferences.useDark')"
      size="44"
      variant="text"
      color="secondary"
      @click="toggle"
    />
    <v-menu v-if="!hideLanguage">
      <template #activator="{ props }">
        <v-btn
          v-bind="props"
          :icon="icons.language"
          :aria-label="t('preferences.language')"
          size="44"
          variant="text"
          color="secondary"
        />
      </template>
      <v-list><LanguageItems /></v-list>
    </v-menu>
  </div>
</template>
