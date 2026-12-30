import type { CardContext } from '@nexumplus/sdk/card';
import { onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue';
import { cardModules, type CardClass } from './modules.ts';

/** The colours a card is given, as those of the theme, which they follow. */
const COLORS = ['accent', 'muted', 'outline', 'raised'] as const;

export interface CardHostOptions {
  /** The address of the module. Fixed: another one needs another host. */
  module: string;
  /** What to give the element. It waits for it. */
  context: () => CardContext | undefined;
  /** Where to put the element. */
  place: Readonly<Ref<HTMLElement | null>>;
  modules?: Pick<typeof cardModules, 'load'>;
}

/** Shows the element of a custom card. `failed` is for good: its device then needs its plain card. */
export function useCardHost({ module, context, place, modules = cardModules }: CardHostOptions) {
  const failed = ref(false);
  const Card = shallowRef<CardClass>();
  let element: InstanceType<CardClass> | undefined;

  function fail(error: unknown): void {
    console.error(`The card ${module} failed`, error);
    failed.value = true;
    element?.remove();
    element = undefined;
  }

  modules.load(module).then((loaded) => (Card.value = loaded), fail);

  watch(
    [Card, context, place],
    ([Loaded, given, parent]) => {
      if (failed.value || !Loaded || !given || !parent) return;
      try {
        if (!element) {
          // Not `createElement`, which reports what a constructor throws instead of throwing it.
          element = new Loaded();
          for (const color of COLORS) element.style.setProperty(`--nexum-${color}`, `rgb(var(--v-theme-${color}))`);
        }
        element.context = given;
      } catch (error) {
        fail(error);
        return;
      }
      if (element.parentNode !== parent) parent.append(element);
    },
    { flush: 'post', immediate: true },
  );
  onScopeDispose(() => {
    element?.remove();
    element = undefined;
  });

  return { failed };
}
