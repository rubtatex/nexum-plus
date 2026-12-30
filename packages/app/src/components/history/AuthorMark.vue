<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import type { LineSaid } from '../../composables/line-text.ts';
import { useAutomationsStore } from '../../stores/automations.ts';

/** Who, or what, did something. */
const props = defineProps<{ author: NonNullable<LineSaid['author']> }>();

const { t } = useI18n();
const automations = useAutomationsStore();
const ICONS = { account: icons.account, token: icons.token, automation: icons.automations, trigger: icons.trigger };
/** Its page, while there is one. */
const page = computed(() => (props.author.automation !== undefined && automations.infoOf(props.author.automation) ? props.author.automation : undefined));
</script>

<template>
  <span class="with-icon author">
    <v-icon :icon="ICONS[author.kind]" size="12" :aria-label="t(`log.authors.${author.kind}`)" role="img" />
    <router-link v-if="page" :to="{ name: 'automation', params: { id: page } }" class="link">{{ author.name }}</router-link>
    <span v-else>{{ author.name }}</span>
  </span>
</template>

<style scoped>
.author {
  color: rgb(var(--v-theme-secondary));
}

.link {
  color: inherit;
  text-decoration: none;
}

.link:hover {
  text-decoration: underline;
}
</style>
