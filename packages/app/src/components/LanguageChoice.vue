<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { icons } from '../brand/icons.ts';
import { chooseLanguage, LANGUAGES } from '../plugins/i18n.ts';

const { t, locale } = useI18n();
</script>

<template>
  <div role="radiogroup" :aria-label="t('preferences.language')" class="languages">
    <button
      v-for="{ code, name } in LANGUAGES"
      :key="code"
      type="button"
      role="radio"
      :aria-checked="code === locale"
      :lang="code"
      class="language"
      :class="{ 'language--current': code === locale }"
      @click="chooseLanguage(code)"
    >
      {{ name }}<v-icon v-if="code === locale" :icon="icons.selected" size="16" />
    </button>
  </div>
</template>

<style scoped>
.languages {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 20px;
}

.language {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 48px;
  padding: 0 14px;
  border: 0;
  border-radius: 10px;
  background: rgb(var(--v-theme-raised));
  color: rgb(var(--v-theme-on-raised));
  font-weight: 600;
  text-align: start;
}

.language--current {
  background: rgb(var(--v-theme-selected));
  color: rgb(var(--v-theme-accent));
}
</style>
