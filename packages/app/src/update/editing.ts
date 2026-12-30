import { hasUnloadWarning } from '../composables/unload.ts';

type Field = HTMLInputElement | HTMLTextAreaElement;

const TYPED = 'textarea, input:is([type="text"], [type="password"], [type="number"], [type="date"], [type="datetime-local"], [type="time"], :not([type]))';

/** What each field held when it was first entered. Those that left the page are dropped. */
const entered = new Map<Field, string>();

function forgetGone(): void {
  for (const field of entered.keys()) if (!field.isConnected) entered.delete(field);
}

function noteField({ target }: FocusEvent): void {
  if (!(target instanceof HTMLElement) || !target.matches(TYPED)) return;
  forgetGone();
  const field = target as Field;
  if (!entered.has(field)) entered.set(field, field.value);
}

/** Call once. */
export function watchFields(): void {
  document.addEventListener('focusin', noteField);
}

/** Whether loading the page again would lose something: work not saved, an open dialog, or a field that was filled in. */
export function isEditing(): boolean {
  forgetGone();
  return (
    hasUnloadWarning() ||
    document.querySelector('.v-dialog.v-overlay--active') !== null ||
    [...entered].some(([field, before]) => field.value !== before)
  );
}
