import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ApiError } from '../api/client.ts';
import { useTranslationsStore } from '../stores/translations.ts';

/**
 * Says what went wrong in the chosen language: in the words of the integration when it refused a command,
 * or as the server does when the code is not known.
 */
export function useErrorText() {
  const { t, te } = useI18n();
  return ({ code, message, refusal }: Pick<ApiError, 'code' | 'message' | 'refusal'>): string => {
    if (refusal) return useTranslationsStore().of(refusal.integration).text(message);
    return te(`errors.${code}`) ? t(`errors.${code}`) : t('errors.unknown', { message });
  };
}

/** Runs a request started by the user, exposing whether it is running and why it failed. */
export function useAction() {
  const errorText = useErrorText();
  const busy = ref(false);
  const error = ref<string>();
  /** Tells which field the error is about. */
  const code = ref<string>();

  /** Returns whether it succeeded. */
  async function run(work: () => Promise<void>): Promise<boolean> {
    if (busy.value) return false;
    busy.value = true;
    error.value = undefined;
    try {
      await work();
      return true;
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught;
      error.value = errorText(caught);
      code.value = caught.code;
      return false;
    } finally {
      busy.value = false;
    }
  }

  return { busy, error, code, run };
}
