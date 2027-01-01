import type { TopicState } from '@nexumplus/core/api-types';
import { defineStore } from 'pinia';
import { computed, onScopeDispose, reactive, ref, shallowRef, watch, type ComputedRef } from 'vue';
import { serverClock } from '../api/server-clock.ts';
import { LiveSocket, type AudioMessage, type SocketRequest } from '../api/socket.ts';
import { useSessionStore } from './session.ts';

/** Shorter interruptions are not worth telling the user about. */
const OFFLINE_AFTER_MS = 2_000;

/** Live values received from the server, by topic. Connected while someone is signed in. */
export const useLiveStore = defineStore('live', () => {
  const session = useSessionStore();
  const topics = reactive(new Map<string, TopicState>());
  const connected = ref(false);
  /** The version that answers. Another object for each connection, even when it is the same. */
  const server = shallowRef<{ version: string }>();

  const audioListeners = new Set<(message: AudioMessage) => void>();

  const socket = new LiveSocket({
    onSnapshot: applySnapshot,
    onPatch: applyPatch,
    onClosed: (topic) => topics.delete(topic),
    onConnectionChange: (value) => {
      connected.value = value;
    },
    onIdentity: session.accept,
    onServer: (version) => (server.value = { version }),
    onAudio: (message) => audioListeners.forEach((listener) => listener(message)),
    // Signed out elsewhere, or the account is over: ask who we are, and come back if still allowed.
    onUnauthenticated: () =>
      void session.refresh().then(() => {
        if (session.status === 'signed-in') socket.connect();
      }),
  });

  watch(
    () => session.status === 'signed-in',
    (signedIn) => {
      if (signedIn) socket.connect();
      else {
        socket.disconnect();
        // They were for whoever was signed in.
        topics.clear();
      }
    },
    { immediate: true, flush: 'sync' },
  );

  /** True when live values have been missing long enough for the user to notice. */
  const isOffline = ref(false);
  watch(
    () => session.status === 'signed-in' && !connected.value,
    (disconnected, _before, onCleanup) => {
      isOffline.value = false;
      if (!disconnected) return;
      const timer = setTimeout(() => {
        isOffline.value = true;
      }, OFFLINE_AFTER_MS);
      onCleanup(() => clearTimeout(timer));
    },
    { immediate: true },
  );

  function applySnapshot(topic: string, state: TopicState): void {
    topics.set(topic, state);
  }

  function applyPatch(topic: string, changes: TopicState, removed: string[]): void {
    const state = topics.get(topic);
    if (!state) return;
    // An action that has just begun tells what time it is for the server.
    for (const [key, value] of Object.entries(changes)) if (key.endsWith('.startedAt')) serverClock.note(Date.parse(String(value)));
    Object.assign(state, changes);
    for (const key of removed) delete state[key];
  }

  function subscribe(topic: string): () => void {
    const unsubscribe = socket.subscribe(topic);
    return () => {
      if (unsubscribe()) topics.delete(topic);
    };
  }

  /** Returns the function that ends it. */
  function onAudio(listener: (message: AudioMessage) => void): () => void {
    audioListeners.add(listener);
    return () => void audioListeners.delete(listener);
  }

  const request = (message: SocketRequest) => socket.request(message);

  const retryNow = () => socket.retryNow();

  return { topics, connected, isOffline, server, subscribe, request, onAudio, retryNow, applySnapshot, applyPatch };
});

/** Follows a topic for as long as the calling component lives. Undefined until the first values. */
export function useTopic(topic: string): ComputedRef<TopicState | undefined> {
  const live = useLiveStore();
  onScopeDispose(live.subscribe(topic));
  return computed(() => live.topics.get(topic));
}

/**
 * Follows several topics whoever shows them: a component made again in another place then finds its values there,
 * instead of being without them until the server has answered.
 */
export function useTopics(wanted: () => readonly string[]): void {
  const live = useLiveStore();
  let followed = new Map<string, () => void>();
  watch(
    wanted,
    (topics) => {
      const next = new Map(topics.map((topic) => [topic, followed.get(topic) ?? live.subscribe(topic)]));
      for (const [topic, unsubscribe] of followed) if (!next.has(topic)) unsubscribe();
      followed = next;
    },
    { immediate: true },
  );
  onScopeDispose(() => followed.forEach((unsubscribe) => unsubscribe()));
}
