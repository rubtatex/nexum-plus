<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useFormat } from '../composables/format.ts';
import type { Download } from '../integrations/catalog.ts';

/** What is under way, and how far the download is when there is one. */
const props = defineProps<{ label: string; download: Download | undefined }>();

const { t } = useI18n();
const format = useFormat();
const percent = computed(() => {
  const { received, total } = props.download ?? {};
  return received !== undefined && total ? (received / total) * 100 : undefined;
});
</script>

<template>
  <div class="download">
    <div class="muted download__text" role="status">
      <span>{{ label }}</span>
      <span v-if="download?.total">
        {{ t('store.progress', { received: format.bytes(download.received), total: format.bytes(download.total) }) }}
      </span>
    </div>
    <v-progress-linear
      :model-value="percent ?? 0"
      :indeterminate="percent === undefined"
      :aria-label="label"
      color="primary"
      bg-color="surface-variant"
      :bg-opacity="1"
      height="10"
      rounded
    />
  </div>
</template>

<style scoped>
.download {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.download__text {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 4px 12px;
}
</style>
