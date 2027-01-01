import type { Scalar, StopOutcome } from '@nexumplus/core/api-types';
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { ApiError } from '../api/client.ts';
import { useDevicesStore } from './devices.ts';
import { useLiveStore } from './live.ts';
import { useSessionStore } from './session.ts';

const TOPIC = 'safety';
/** A connection can be dead without the browser knowing: past this, the stop also takes the other way. */
const STOP_NOTICED_MS = 1_000;

export interface DeviceOutcome {
  id: string;
  name: string;
  outcome: StopOutcome;
}

/** A lock someone chose to leave as it is. */
export interface KeptLock {
  id: string;
  device: string;
  capability: string;
  /** Of the device, then of the lock. */
  name: string;
  lock: string;
  /** False when nobody knows whether it is closed. */
  isKnown: boolean;
  /** What opens it, or null until the device is described. */
  openValue: Scalar;
  /** Whether the caller may open it. */
  mayOpen: boolean;
}

/** What needs attention comes first. */
const ORDER: Record<StopOutcome, number> = { not_sent: 0, unconfirmed: 1, pending: 2, confirmed: 3 };

/** The general stop, whoever pressed it. */
export const useSafetyStore = defineStore('safety', () => {
  const session = useSessionStore();
  const live = useLiveStore();
  const devices = useDevicesStore();

  const stopError = ref<ApiError>();
  /** Goes up with every sign of life of the topic. */
  let changes = 0;

  watch(
    () => session.can('safety.stop'),
    (allowed, _before, onCleanup) => {
      if (allowed) onCleanup(live.subscribe(TOPIC));
      stopError.value = undefined;
    },
    { immediate: true, flush: 'sync' },
  );

  const state = computed(() => live.topics.get(TOPIC));
  watch(state, () => (changes += 1), { deep: true, flush: 'sync' });
  const active = computed(() => state.value?.active === true);
  const stoppedAt = computed(() => textOf(state.value?.stoppedAt));
  const stoppedBy = computed(() => textOf(state.value?.stoppedByName));
  /** A device removed since is left out, unless its stop is in doubt. */
  const outcomes = computed<DeviceOutcome[]>(() =>
    Object.entries(state.value ?? {})
      .filter(([key]) => key.startsWith('device.'))
      .map(([key, outcome]) => {
        const id = key.slice('device.'.length);
        return { id, name: devices.summaries?.get(id)?.name ?? id, outcome: outcome as StopOutcome };
      })
      .filter(({ id, outcome }) => outcome !== 'confirmed' || devices.summaries?.has(id) !== false)
      .sort((a, b) => ORDER[a.outcome] - ORDER[b.outcome]),
  );
  const kept = computed<KeptLock[]>(() =>
    Object.entries(state.value ?? {}).flatMap(([key, value]) => {
      const [type, id = '', capability = ''] = key.split('.');
      if (type !== 'kept' || devices.summaries?.has(id) === false) return [];
      const name = devices.summaries?.get(id)?.name ?? id;
      const lock = devices.descriptions.get(id)?.capabilities.find((other) => other.key === capability);
      return [
        {
          id: `${id}.${capability}`,
          device: id,
          capability,
          name,
          lock: lock?.name ?? capability,
          isKnown: value !== null,
          openValue: lock?.safeValue ?? null,
          mayOpen: devices.accessTo(id, capability)?.refusal === null,
        },
      ];
    }),
  );
  const pending = computed(() => outcomes.value.some(({ outcome }) => outcome === 'pending'));
  /** A device may still be running: what the notice shows with a warning. */
  const incomplete = computed(() => outcomes.value.some(({ outcome }) => outcome === 'not_sent' || outcome === 'unconfirmed'));

  /** Until it is known that there is no device, there may be something to stop. */
  const canStop = computed(() => session.can('safety.stop') && devices.summaries?.size !== 0);

  /**
   * Over the WebSocket, then over HTTP if that fails or if nothing shows that it was received. Stopping
   * twice is harmless. Never throws: a stop that did not leave is told by `stopError`.
   */
  async function stop(): Promise<void> {
    stopError.value = undefined;
    const before = changes;
    const answer = live.request({ type: 'stop' }).then(
      () => 'done' as const,
      () => 'failed' as const,
    );
    const outcome = await Promise.race([answer, silence()]);
    if (outcome === 'done' || (outcome === 'silent' && changes !== before)) return;
    try {
      await session.api.safety.stop();
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      stopError.value = error;
    }
  }

  /** Rejects with an `ApiError`. */
  async function release(): Promise<void> {
    if (live.connected) await live.request({ type: 'release' });
    else await session.api.safety.release();
  }

  /** The only command the server takes while everything is stopped. Rejects with an `ApiError`. */
  async function open({ device, capability, openValue: value }: KeptLock): Promise<void> {
    await live.request({ type: 'command', device, capability, value });
  }

  return { active, stoppedAt, stoppedBy, outcomes, kept, pending, incomplete, canStop, stopError, stop, release, open };
});

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function silence(): Promise<'silent'> {
  return new Promise((resolve) => setTimeout(() => resolve('silent'), STOP_NOTICED_MS));
}
