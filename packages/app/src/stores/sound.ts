import { defineStore } from 'pinia';
import { computed, onScopeDispose, ref, watch } from 'vue';
import { ApiError } from '../api/client.ts';
import type { AudioMessage, SocketRequest } from '../api/socket.ts';
import { createClientId, describeBrowser } from '../audio/browser.ts';
import { Player } from '../audio/player.ts';
import { readPreference, writePreference } from '../composables/preferences.ts';
import { useLiveStore } from './live.ts';
import { useSessionStore } from './session.ts';

/** What this browser keeps, for each account: the server gives an id to one account only. */
interface Kept {
  /** Always there while sound is on: a tab that saw it on without an id would make its own. */
  client?: string;
  name: string;
  isOn: boolean;
}

/** Sounds of the server heard in this browser. Its tabs are one client: the server chooses which of them plays. */
export const useSoundStore = defineStore('sound', () => {
  const session = useSessionStore();
  const live = useLiveStore();

  const isOn = ref(false);
  const name = ref(describeBrowser());
  /** Absent until sound was turned on once, and after the server forgot it. */
  const client = ref<string>();
  /** Why it could not be turned on. */
  const error = ref<ApiError>();
  const isReady = ref(false);
  /** Not before the browser had its chance to start by itself. */
  const isTried = ref(false);
  /** The browser waits for a click. */
  const isBlocked = computed(() => isOn.value && isTried.value && !isReady.value);

  const player = new Player({
    onReport: (stream, state, reason) => tell({ type: 'audio_report', stream, state, ...(reason && { reason }) }),
    onReady: (ready) => (isReady.value = ready),
  });

  const user = computed(() => (session.status === 'signed-in' ? session.user?.id : undefined));
  const keyOf = (id: string) => `sound.${id}`;

  const keptBy = (id: string | undefined) => parse(id === undefined ? null : readPreference(keyOf(id)));

  function read(id: string | undefined): void {
    const kept = keptBy(id);
    client.value = kept.client;
    name.value = kept.name;
    isOn.value = kept.isOn;
  }

  function keep(): void {
    if (user.value === undefined) return;
    const kept: Kept = { ...(client.value !== undefined && { client: client.value }), name: name.value, isOn: isOn.value };
    writePreference(keyOf(user.value), JSON.stringify(kept));
  }

  watch(user, read, { immediate: true, flush: 'sync' });
  /** Another tab changed it. */
  function follow(): void {
    const [wasOn, before] = [isOn.value, client.value];
    read(user.value);
    // Turning on or off is seen by the watcher below, another id is not.
    if (!wasOn || !isOn.value || client.value === before) return;
    player.silence();
    void announce();
  }

  /** Whether another tab has already put another id in the place of this one, which is then that of this tab too. */
  function followOtherId(): boolean {
    const { client: kept } = keptBy(user.value);
    if (kept === undefined || kept === client.value) return false;
    follow();
    return true;
  }

  const onStorage = ({ key }: StorageEvent) => {
    if (user.value !== undefined && key === `nexum.${keyOf(user.value)}`) follow();
  };
  addEventListener('storage', onStorage);
  onScopeDispose(() => removeEventListener('storage', onStorage));

  /** Without waiting: the connection may be gone, and then nothing plays any more. */
  function tell(message: SocketRequest): void {
    live.request(message).catch((caught: unknown) => {
      if (!(caught instanceof ApiError)) throw caught;
    });
  }

  async function announce(isSecondTry = false): Promise<void> {
    const announced = client.value;
    if (announced === undefined) return;
    try {
      const { audio } = await live.request({ type: 'audio_on', client: announced, name: name.value, ready: isReady.value });
      if (!audio || audio.client !== client.value) return;
      name.value = audio.name;
      keep();
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught;
      // It is said again once connected.
      if (caught.code === 'unreachable') return;
      // The refused id was replaced meanwhile, here or in another tab.
      if (client.value !== announced || followOtherId()) return;
      if (caught.code === 'audio_client_taken' && !isSecondTry) {
        client.value = createClientId();
        keep();
        return announce(true);
      }
      client.value = undefined;
      error.value = caught;
      isOn.value = false;
      keep();
    }
  }

  watch(
    [isOn, isReady, () => live.connected],
    ([on, , connected], [wasOn]) => {
      if (!connected || !on) player.silence();
      if (!connected) return;
      if (on) void announce();
      else if (wasOn) tell({ type: 'audio_off' });
    },
    { immediate: true },
  );

  async function unlock(): Promise<void> {
    // It may have started by itself, which no event tells.
    isReady.value = await player.unlock();
    isTried.value = true;
  }

  watch(
    isOn,
    (on) => {
      isTried.value = false;
      if (on) void unlock();
    },
    { immediate: true },
  );

  // Any click will do, not only the one on the notice.
  watch(
    () => isOn.value && !isReady.value,
    (isWaiting, _before, onCleanup) => {
      if (!isWaiting) return;
      const onGesture = () => void unlock();
      for (const type of ['click', 'keydown']) addEventListener(type, onGesture, { capture: true });
      onCleanup(() => {
        for (const type of ['click', 'keydown']) removeEventListener(type, onGesture, { capture: true });
      });
    },
    { immediate: true },
  );

  function receive(message: AudioMessage): void {
    switch (message.type) {
      case 'audio_play':
        void player.play(message.stream, message.url);
        break;
      case 'audio_stop':
        player.stop(message.stream);
        break;
      case 'audio_client':
        if (message.client !== client.value) return;
        name.value = message.name;
        keep();
        break;
      case 'audio_off':
        // Sound may be on again in another tab, with a new id.
        if (followOtherId()) return;
        client.value = undefined;
        isOn.value = false;
        keep();
        break;
    }
  }
  onScopeDispose(live.onAudio(receive));
  onScopeDispose(() => player.silence());

  /** Turn it on from a click: browsers require one. */
  function set(on: boolean): void {
    error.value = undefined;
    if (on) {
      client.value ??= createClientId();
      void unlock();
    }
    isOn.value = on;
    keep();
  }

  async function rename(next: string): Promise<void> {
    if (client.value !== undefined) {
      try {
        await session.api.audio.renameClient(client.value, { name: next });
      } catch (caught) {
        // Forgotten while sound was off here: it takes the name when it comes back.
        if (!(caught instanceof ApiError) || caught.code !== 'unknown_audio_client') throw caught;
      }
    }
    name.value = next;
    keep();
  }

  return { isOn, name, client, error, isBlocked, set, unlock, rename };
});

function parse(text: string | null): Kept {
  const nothing: Kept = { name: describeBrowser(), isOn: false };
  if (text === null) return nothing;
  try {
    const { client, name, isOn } = JSON.parse(text) as Partial<Kept>;
    return { ...(typeof client === 'string' && { client }), name: typeof name === 'string' ? name : nothing.name, isOn: isOn === true && typeof client === 'string' };
  } catch {
    return nothing;
  }
}
