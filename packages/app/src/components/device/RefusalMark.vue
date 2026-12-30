<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import type { Refusal } from '../../devices/access.ts';

/** Why the caller may not drive a device, or one of its capabilities. */
defineProps<{ refusal: Refusal }>();
const { t } = useI18n();
</script>

<template>
  <span class="muted with-icon"><v-icon :icon="icons.refused" size="12" />{{ t(`device.refusals.${refusal}`) }}</span>
</template>
