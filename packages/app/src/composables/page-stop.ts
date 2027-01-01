import { computed, shallowReactive, shallowRef } from 'vue';

/** Where the general stop of the page is, in pixels of the window. */
export interface StopPlace {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** The layers of the open dialogs, the one in front last. */
const layers = shallowReactive<HTMLElement[]>([]);

/** What the general stop must be drawn in to stay usable: the dialog in front, or nothing when there is none. */
export const frontLayer = computed(() => layers.at(-1));

/** Set while the stop is drawn over a dialog, which leaves it its place. */
export const stopPlace = shallowRef<StopPlace>();

/** Tells that a dialog opened. Call what it returns once the dialog has left the screen. */
export function noteLayer(layer: HTMLElement): () => void {
  layers.push(layer);
  return () => {
    const index = layers.lastIndexOf(layer);
    if (index !== -1) layers.splice(index, 1);
  };
}

const FOCUSABLE = 'button, [href], input:not([type="hidden"]), select, textarea, summary, [tabindex], [contenteditable]';

/** What Tab reaches in there, in order. The same elements as for Vuetify, which keeps the focus inside its dialogs. */
export function tabStops(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.matches(':disabled') &&
      !element.closest('[inert]') &&
      (!element.parentElement?.closest('details:not([open])') || element.matches('details > summary')) &&
      (element.offsetParent !== null || element.getClientRects().length > 0),
  );
}
