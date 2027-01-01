<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import CountMark from '../../components/CountMark.vue';
import { useSettingsPages } from '../../composables/settings-pages.ts';

const { t } = useI18n();
const { pages } = useSettingsPages();
</script>

<template>
  <ul class="list">
    <li v-for="{ name, icon, count } in pages" :key="name">
      <router-link :to="{ name }" class="row-card page">
        <span class="tile"><v-icon :icon="icon" /></span>
        <strong>{{ t(`nav.${name}`) }}</strong>
        <CountMark :count="count" :label="t('store.updates', count)" class="ms-auto" />
      </router-link>
    </li>
  </ul>
</template>

<style scoped>
.list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.page {
  color: inherit;
  text-decoration: none;
}

.page:hover {
  background: rgb(var(--v-theme-raised));
}
</style>
