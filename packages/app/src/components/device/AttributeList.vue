<script setup lang="ts">
import type { Attribute, Scalar, TopicState } from '@nexumplus/core/api-types';
import { useI18n } from 'vue-i18n';
import { useFormat } from '../../composables/format.ts';

defineProps<{ attributes: readonly Attribute[]; state: TopicState | undefined }>();

const { t } = useI18n();
const format = useFormat();

function show(attribute: Attribute, value: Scalar | undefined): string {
  if (value === null || value === undefined) return '–';
  switch (attribute.kind) {
    case 'number':
      return format.quantity(Number(value), attribute.unit);
    case 'boolean':
      return value === true ? t('common.yes') : t('common.no');
    case 'choice':
      return attribute.options.find((option) => option.value === value)?.label ?? String(value);
    case 'text':
      return String(value);
  }
}
</script>

<template>
  <dl class="attributes">
    <div v-for="attribute in attributes" :key="attribute.key" class="attribute">
      <dt class="muted">{{ attribute.name }}</dt>
      <dd>{{ show(attribute, state?.[`attribute.${attribute.key}`]) }}</dd>
    </div>
  </dl>
</template>

<style scoped>
.attributes {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 18px;
  margin: 0;
}

.attribute {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}

dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  overflow-wrap: anywhere;
}
</style>
