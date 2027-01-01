<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { frontLayer, stopPlace, tabStops } from '../composables/page-stop.ts';
import { useSafetyStore } from '../stores/safety.ts';
import GeneralStopButton from './GeneralStopButton.vue';

/**
 * The general stop of the page. While a dialog is open, the same button is drawn in the layer of that dialog, at the
 * very place it has on the page: above the dimmed background, and within what a screen reader is given to read.
 */
const safety = useSafetyStore();

const holder = ref<HTMLElement>();
const stop = ref<HTMLElement>();
const isMounted = ref(false);
onMounted(() => (isMounted.value = true));
onBeforeUnmount(() => (isMounted.value = false));

const layer = computed(() => (isMounted.value && safety.canStop ? frontLayer.value : undefined));

function measure(): void {
  if (!holder.value || !layer.value) return;
  const { top, left, width, height } = holder.value.getBoundingClientRect();
  const before = stopPlace.value;
  if (before?.top === top && before.left === left && before.width === width && before.height === height) return;
  stopPlace.value = { top, left, width, height };
}

/** The page takes a moment to settle when the window changes, more so between the layouts of a phone and of a desktop. */
const SETTLED_MS = 500;
let frame = 0;
function follow(): void {
  const start = performance.now();
  const next = () => {
    measure();
    if (performance.now() - start < SETTLED_MS) frame = requestAnimationFrame(next);
  };
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(next);
}

let hadFocus = false;
// Before anything is drawn: the button is still where it was.
watch(
  layer,
  (now) => {
    hadFocus = stop.value?.contains(document.activeElement) ?? false;
    if (now) measure();
    else stopPlace.value = undefined;
  },
  { flush: 'sync' },
);

watch(
  layer,
  (now, _before, onCleanup) => {
    // An element that moves in the document loses the focus.
    if (hadFocus && stop.value) tabStops(stop.value)[0]?.focus({ preventScroll: true });
    if (!now) return;
    follow();
    addEventListener('resize', follow);
    now.addEventListener('keydown', moveFocus);
    onCleanup(() => {
      cancelAnimationFrame(frame);
      removeEventListener('resize', follow);
      now.removeEventListener('keydown', moveFocus);
    });
  },
  { flush: 'post' },
);

/** A dialog sends Tab from its last control to its first one: the stop comes between the two. */
function moveFocus(event: KeyboardEvent): void {
  const content = layer.value?.querySelector(':scope > .v-overlay__content');
  const button = stop.value && tabStops(stop.value)[0];
  if (event.key !== 'Tab' || !(event.target instanceof Element) || !content || !button) return;

  const inside = tabStops(content);
  const first = inside[0];
  const last = inside.at(-1);
  let next: HTMLElement | undefined;
  if (button.contains(event.target)) next = event.shiftKey ? last : first;
  else if (!last || (event.shiftKey ? event.target === content || event.target === first : last.contains(event.target))) next = button;
  if (!next) return;
  event.preventDefault();
  // Vuetify would move the focus once more.
  event.stopPropagation();
  next.focus();
}

const box = computed(() => {
  if (!layer.value || !stopPlace.value) return undefined;
  const { top, left, width, height } = stopPlace.value;
  return { top: `${top}px`, left: `${left}px`, width: `${width}px`, height: `${height}px` };
});
</script>

<template>
  <!-- Keeps the place of the button, so that nothing moves around it. -->
  <div ref="holder" class="holder" :style="box && { width: box.width, height: box.height }">
    <Teleport :to="layer" :disabled="!layer">
      <div ref="stop" class="place" :class="{ 'place--raised': layer }" :style="box"><GeneralStopButton /></div>
    </Teleport>
  </div>
</template>

<style scoped>
.holder {
  flex: none;
}

/* From the right, as on the page, if its text changes. */
.place {
  display: flex;
  justify-content: flex-end;
}

.place--raised {
  position: fixed;
  z-index: 1;
  pointer-events: auto;
}
</style>
