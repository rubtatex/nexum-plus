<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useFormat } from '../../composables/format.ts';
import { useNow } from '../../composables/now.ts';
import type { StoreStatus } from '../../integrations/catalog.ts';

/** How recent what the store says is, and what keeps it from being more so. Always there, so that nothing moves. */
const props = defineProps<{ status: StoreStatus; mayCheck: boolean; busy: boolean }>();
const emit = defineEmits<{ check: [] }>();

const { t } = useI18n();
const format = useFormat();

// The server does not say when the wait is over.
const now = useNow(() => props.status.rateLimitedUntil !== null);
const isWaiting = computed(() => {
  const until = props.status.rateLimitedUntil;
  return until !== null && Date.parse(until) > now.value;
});

const problem = computed(() => {
  const { index, readAt } = props.status;
  if (index === 'ok' || index === 'unread') return undefined;
  const when = readAt ? t('store.readAt', { date: format.dateTime(readAt) }) : t('store.neverRead');
  return `${t(`store.index.${index}`)}, ${when}`;
});
</script>

<template>
  <div class="status muted" role="status">
    <span v-if="status.checking" class="with-icon">
      <v-progress-circular indeterminate size="14" width="2" />{{ t('store.checking') }}
    </span>
    <template v-else>
      <span v-if="isWaiting" class="with-icon text-warning">
        <v-icon :icon="icons.pending" size="14" />{{ t('store.waitUntil', { time: format.hour(status.rateLimitedUntil!) }) }}
      </span>
      <span v-if="problem" class="with-icon text-warning"><v-icon :icon="icons.warning" size="14" />{{ problem }}</span>
      <span v-if="!isWaiting && !problem">
        {{ status.checkedAt ? t('store.checkedAt', { date: format.dateTime(status.checkedAt) }) : t('store.neverChecked') }}
      </span>
      <v-btn v-if="problem && !isWaiting && mayCheck" :disabled="busy" @click="emit('check')">{{ t('common.retry') }}</v-btn>
    </template>
  </div>
</template>

<style scoped>
.status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 16px;
  min-height: 44px;
}
</style>
