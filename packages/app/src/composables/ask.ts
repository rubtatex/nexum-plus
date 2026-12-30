import { onScopeDispose, reactive, ref, shallowRef, watch } from 'vue';

/** A question to the user, for a `ConfirmDialog`: open while `isOpen`, about `subject`. */
export function useAsk<Subject>() {
  const subject = shallowRef<Subject>();
  const isOpen = ref(false);
  let answer: ((isWanted: boolean) => void) | undefined;

  function settle(isWanted: boolean): void {
    answer?.(isWanted);
    answer = undefined;
  }
  // However it closes.
  watch(isOpen, (open) => !open && settle(false), { flush: 'sync' });
  onScopeDispose(() => settle(false));

  /** Resolves to whether the user confirmed. */
  function ask(about: Subject): Promise<boolean> {
    settle(false);
    return new Promise((resolve) => {
      answer = resolve;
      subject.value = about;
      isOpen.value = true;
    });
  }

  return reactive({ subject, isOpen, ask, confirm: () => settle(true) });
}
