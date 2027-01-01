<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { VDialog } from 'vuetify/components';
import { noteLayer, stopPlace } from '../composables/page-stop.ts';
import { useSafetyStore } from '../stores/safety.ts';

/**
 * A titled dialog. The `actions` slot holds its buttons, the main one last. The general stop of the page stays usable in
 * front of it (`PageStop.vue`), so every dialog must be made with this component.
 */
defineProps<{ title: string; persistent?: boolean }>();
const open = defineModel<boolean>({ required: true });

const { t } = useI18n();
const safety = useSafetyStore();

const dialog = ref<VDialog>();
let release: (() => void) | undefined;
function leave(): void {
  release?.();
  release = undefined;
}
watch(
  open,
  (isOpen) => {
    const layer = dialog.value?.rootEl;
    if (!isOpen || !layer) return;
    leave();
    release = noteLayer(layer);
  },
  { immediate: true, flush: 'post' },
);
// Once the background is no longer dimmed, unless it was opened again meanwhile.
const onAfterLeave = () => {
  if (!open.value) leave();
};
onBeforeUnmount(leave);

const WIDTH = 460;
const MARGIN = 24;
const GAP = 12;
/** The card starts below the stop when it would otherwise reach under it. */
const contentStyle = computed(() => {
  if (!stopPlace.value) return undefined;
  const { top, left, height } = stopPlace.value;
  const right = (innerWidth + Math.min(WIDTH, innerWidth - 2 * MARGIN)) / 2;
  if (right + GAP <= left) return undefined;
  const above = Math.ceil(top + height + GAP);
  return { marginTop: `${above}px`, maxHeight: `calc(100% - ${above + MARGIN}px)` };
});

/** The notice of the page is behind the dialog, where a screen reader may not go. */
const stopState = computed(() => {
  if (safety.stopError) return t('stop.failed');
  if (!safety.active) return '';
  if (safety.pending) return t('stop.inProgress');
  return safety.incomplete ? t('stop.incomplete') : t('stop.active');
});
</script>

<template>
  <v-dialog
    ref="dialog"
    v-model="open"
    :max-width="WIDTH"
    :persistent="persistent"
    :aria-label="title"
    :content-props="{ style: contentStyle }"
    @after-leave="onAfterLeave"
  >
    <v-card role="document" class="dialog">
      <h2 class="card-title">{{ title }}</h2>
      <slot />
      <div class="actions"><slot name="actions" /></div>
    </v-card>
    <div role="status" class="d-sr-only">{{ stopState }}</div>
  </v-dialog>
</template>

<style scoped>
.dialog {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 24px;
  overflow-wrap: anywhere;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
</style>
