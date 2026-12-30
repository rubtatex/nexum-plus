import type { Device } from '@nexumplus/core/api-types';
import { defineStore } from 'pinia';
import { computed, onScopeDispose, reactive, ref, watch } from 'vue';
import { ApiError } from '../api/client.ts';
import { readAccess, type CapabilityAccess } from '../devices/access.ts';
import { useLiveStore } from './live.ts';
import { translateDevice } from '../integrations/translate.ts';
import { useSessionStore } from './session.ts';
import { useTranslationsStore } from './translations.ts';

const TOPIC = 'devices';
/** What the caller may do with each of them. */
const ACCESS_TOPIC = 'access';

/** The live values of one device. */
export const deviceTopic = (id: string): string => `device/${id}`;

export interface DeviceSummary {
  id: string;
  name: string;
  available: boolean;
  /** Something is away from its safe value. */
  active: boolean;
}

/** What devices are, from the API, and which exist, from the topic `devices`. */
export const useDevicesStore = defineStore('devices', () => {
  const session = useSessionStore();
  const live = useLiveStore();
  const translations = useTranslationsStore();
  /** As the server gives them. */
  const read = reactive(new Map<string, Device>());
  /** In the chosen language. */
  const descriptions = computed<ReadonlyMap<string, Device>>(
    () => new Map([...read].map(([id, device]) => [id, translateDevice(device, translations.of(device.integration))])),
  );
  const error = ref<ApiError>();

  watch(
    () => session.can('devices.view'),
    (allowed, _before, onCleanup) => {
      if (!allowed) {
        read.clear();
        return;
      }
      const subscriptions = [live.subscribe(TOPIC), live.subscribe(ACCESS_TOPIC)];
      onCleanup(() => subscriptions.forEach((leave) => leave()));
    },
    { immediate: true, flush: 'sync' },
  );

  /** Undefined until the server said which devices exist. */
  const summaries = computed<ReadonlyMap<string, DeviceSummary> | undefined>(() => {
    const state = live.topics.get(TOPIC);
    if (!state) return undefined;
    const found = new Map<string, DeviceSummary>();
    for (const key of Object.keys(state)) {
      if (!key.endsWith('.name')) continue;
      const id = key.slice(0, -'.name'.length);
      found.set(id, {
        id,
        name: String(state[key]),
        available: state[`${id}.available`] === true,
        active: state[`${id}.active`] === true,
      });
    }
    return found;
  });

  /** Those that can be shown, in the order of the server. */
  const list = computed(() => [...descriptions.value.values()].filter(({ id }) => summaries.value?.has(id)));

  /** Whether it is there and described: what a card about it needs. */
  const isShown = (id: string): boolean => summaries.value?.has(id) === true && descriptions.value.has(id);

  /** Whether the caller may change it, besides driving it. */
  const isConfigurable = (id: string): boolean => live.topics.get(ACCESS_TOPIC)?.[`${id}.configure`] === true;
  const accessTo = (id: string, capability: string): CapabilityAccess | undefined =>
    readAccess(live.topics.get(ACCESS_TOPIC), id, capability);

  let reading = 0;
  async function load(): Promise<void> {
    const number = (reading += 1);
    try {
      const devices = await session.api.devices.list();
      if (number !== reading) return;
      error.value = undefined;
      read.clear();
      for (const device of devices) read.set(device.id, device);
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught;
      if (number === reading) error.value = caught;
    }
  }

  // Revisions start again with the server, so everything is read again after a reconnection.
  watch(
    [() => live.connected, () => [...(summaries.value?.keys() ?? [])].join()],
    ([connected, ids], [wasConnected]) => {
      if (!connected || !summaries.value) return;
      const isKnown = ids.split(',').every((id) => read.has(id));
      if (ids === '') read.clear();
      else if (!wasConnected || !isKnown) void load();
    },
  );

  function accept(device: Device): void {
    read.set(device.id, device);
  }

  /** Reads one description again. */
  async function refresh(id: string): Promise<void> {
    try {
      accept(await session.api.devices.read(id));
    } catch (caught) {
      // Removed meanwhile, or the connection is lost: the topic will tell.
      if (!(caught instanceof ApiError)) throw caught;
    }
  }

  return { summaries, descriptions, list, error, isShown, isConfigurable, accessTo, load, accept, refresh };
});

/** The live side of one device, followed for as long as the calling component lives. */
export function useDevice(id: string) {
  const live = useLiveStore();
  const devices = useDevicesStore();
  onScopeDispose(live.subscribe(deviceTopic(id)));

  const state = computed(() => live.topics.get(deviceTopic(id)));
  const description = computed(() => devices.descriptions.get(id));

  watch(
    () => state.value?.revision,
    (revision) => {
      if (typeof revision === 'number' && revision !== description.value?.revision) void devices.refresh(id);
    },
  );

  return { state, description };
}
