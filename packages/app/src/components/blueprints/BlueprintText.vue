<script setup lang="ts">
import { ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { copyText, downloadText } from '../../blueprints/files.ts';
import { icons } from '../../brand/icons.ts';

/** The text of a blueprint, to read and to share. */
const props = defineProps<{ text: string; fileName: string }>();

const { t } = useI18n();
const sheet = useTemplateRef<HTMLElement>('sheet');
const isCopied = ref(false);
watch(
  () => props.text,
  () => (isCopied.value = false),
);
async function copy(): Promise<void> {
  isCopied.value = await copyText(props.text, sheet.value);
}
</script>

<template>
  <div class="shared">
    <div class="buttons">
      <v-btn :prepend-icon="icons.copy" @click="copy">{{ isCopied ? t('common.copied') : t('common.copy') }}</v-btn>
      <v-btn :prepend-icon="icons.download" @click="downloadText(fileName, text)">{{ t('blueprints.download') }}</v-btn>
    </div>
    <pre ref="sheet" class="sheet" tabindex="0" :aria-label="t('blueprints.text')">{{ text }}</pre>
  </div>
</template>

<style scoped>
.shared {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.sheet {
  max-height: 60vh;
  margin: 0;
  padding: 12px;
  overflow: auto;
  border: 1px solid rgb(var(--v-theme-outline));
  border-radius: 12px;
  font: 13px/20px ui-monospace, Consolas, Menlo, monospace;
}
</style>
