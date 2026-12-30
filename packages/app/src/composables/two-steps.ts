import { ref, shallowRef } from 'vue';
import { ApiError } from '../api/client.ts';

export interface TwoStepsRequests<Wanted, Preview, Result> {
  /** Downloads and describes. */
  ask: (wanted: Wanted) => Promise<Preview>;
  confirm: (preview: Preview) => Promise<Result>;
  forget: (id: string) => Promise<void>;
  /** The server refuses these before it uses the preview: the same one can be confirmed later. */
  keepsPreview: ReadonlySet<string>;
}

/** Download and look, then confirm what was seen. */
export function useTwoSteps<Wanted, Preview extends { id: string }, Result>(requests: TwoStepsRequests<Wanted, Preview, Result>) {
  const preview = shallowRef<Preview>();
  const error = shallowRef<ApiError>();
  const isDownloading = ref(false);
  const isInstalling = ref(false);
  /** A download cannot be stopped: one that was left is thrown away when it arrives. */
  let attempt = 0;
  /** The server no longer has the preview, or is told so. */
  let isOver = true;

  /** It would go away by itself after a while. */
  function discard({ id }: Preview): void {
    void requests.forget(id).catch((caught: unknown) => {
      if (!(caught instanceof ApiError)) throw caught;
    });
  }

  /** What is shown stays, for a dialog that is closing. */
  function leave(): void {
    attempt += 1;
    // Being installed, it is no longer ours to throw away.
    if (preview.value && !isOver && !isInstalling.value) discard(preview.value);
    isOver = true;
  }

  function reset(): void {
    leave();
    preview.value = undefined;
    error.value = undefined;
    isDownloading.value = false;
  }

  async function start(wanted: Wanted): Promise<void> {
    reset();
    const number = attempt;
    isDownloading.value = true;
    try {
      const found = await requests.ask(wanted);
      if (number !== attempt) {
        discard(found);
        return;
      }
      preview.value = found;
      isOver = false;
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught;
      if (number === attempt) error.value = caught;
    } finally {
      if (number === attempt) isDownloading.value = false;
    }
  }

  /** Installs what is shown, and only that. Undefined when it did not work. */
  async function confirm(): Promise<Result | undefined> {
    const shown = preview.value;
    if (!shown || isInstalling.value) return undefined;
    isInstalling.value = true;
    error.value = undefined;
    try {
      const installed = await requests.confirm(shown);
      isOver = true;
      return installed;
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught;
      error.value = caught;
      if (!requests.keepsPreview.has(caught.code)) {
        discard(shown);
        isOver = true;
        preview.value = undefined;
      }
      return undefined;
    } finally {
      isInstalling.value = false;
    }
  }

  /** Its time is over: the server has forgotten it. */
  function expire(): void {
    if (!preview.value || isInstalling.value) return;
    isOver = true;
    preview.value = undefined;
    error.value = new ApiError(404, 'unknown_preview', 'Expired');
  }

  return { preview, error, isDownloading, isInstalling, start, confirm, expire, leave, reset };
}
