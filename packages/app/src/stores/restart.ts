import { defineStore } from 'pinia';
import { ref, shallowRef, watch } from 'vue';
import { ApiError } from '../api/client.ts';
import { page } from '../update/page.ts';
import { useLiveStore } from './live.ts';
import { useSessionStore } from './session.ts';

const RETRY_MS = 2_000;
/** The old version is back within two minutes when the new one does not work. */
const LATE_MS = 180_000;

export interface Restart {
  from: string;
  to: string;
}

/** Waits for the server that was just asked to change its version, whatever happens to the connection and to the session. */
export const useRestartStore = defineStore('restart', () => {
  const session = useSessionStore();
  const live = useLiveStore();

  /** What is waited for. Undefined otherwise. */
  const current = shallowRef<Restart>();
  /** It takes longer than it should. The wait goes on. */
  const isLate = ref(false);
  let timer: ReturnType<typeof setInterval> | undefined;
  let deadline = 0;
  let isLooking = false;

  function begin(restart: Restart): void {
    end();
    current.value = restart;
    deadline = Date.now() + LATE_MS;
    timer = setInterval(() => void look(), RETRY_MS);
  }

  function end(): void {
    clearInterval(timer);
    current.value = undefined;
    isLate.value = false;
  }

  function reload(): void {
    clearInterval(timer);
    page.reload();
  }

  async function look(): Promise<void> {
    if (!current.value || isLooking) return;
    isLooking = true;
    try {
      isLate.value = Date.now() > deadline;
      if (session.status === 'unreachable') await session.refresh();
      else if (live.connected) await ask(current.value);
      else live.retryNow();
    } finally {
      isLooking = false;
    }
  }

  async function ask({ from }: Restart): Promise<void> {
    try {
      const { version, step } = await session.api.update.read();
      if (version !== from) reload();
      // Back without having changed: the outcome says why. Before it goes, it still says what it is about to do.
      else if (step !== 'restarting') end();
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      // It answers, but no longer the same to this account.
      if (error.code !== 'unreachable' && session.status === 'signed-in') reload();
    }
  }

  watch(
    () => live.server,
    () => void look(),
  );
  // A session opened since the version left did not come back with it: the page then leads to signing in.
  watch(
    () => session.status,
    (status) => {
      if (current.value && (status === 'signed-out' || status === 'onboarding')) reload();
    },
  );

  return { current, isLate, begin };
});
