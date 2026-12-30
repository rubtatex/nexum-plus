<script setup lang="ts">
import { useI18n } from 'vue-i18n';

/** Where a community integration comes from: the list, or only the address of its repository. */
defineProps<{ listed: boolean }>();
const { t } = useI18n();
</script>

<template>
  <span class="mark" :class="{ 'text-warning': !listed }">{{ t(`store.sources.${listed ? 'listed' : 'address'}`) }}</span>
</template>

<style scoped>
.mark {
  flex: none;
  padding: 2px 8px;
  border-radius: 6px;
  background: rgb(var(--v-theme-raised));
  font-weight: 600;
}
</style>
