import type { AudioOutput } from '@nexumplus/core/api-types';
import { defineStore } from 'pinia';
import { computed, watch } from 'vue';
import { i18n } from '../plugins/i18n.ts';
import { useLiveStore } from './live.ts';
import { useSessionStore } from './session.ts';
import { useTranslationsStore } from './translations.ts';

const TOPIC = 'audio';
/** The target that stands for every browser and app connected with sound on. */
export const EVERY_CLIENT = 'clients';
const DEFAULT_OUTPUT = 'server:default';
const DEFAULT_TARGET = 'default.';
const KINDS = ['server', 'client', 'integration'];

/** The outputs, and where sounds are heard by default. */
export const useAudioStore = defineStore('audio', () => {
  const session = useSessionStore();
  const live = useLiveStore();
  const translations = useTranslationsStore();

  watch(
    () => session.can('devices.view'),
    (allowed, _before, onCleanup) => {
      if (allowed) onCleanup(live.subscribe(TOPIC));
    },
    { immediate: true, flush: 'sync' },
  );

  const state = computed(() => live.topics.get(TOPIC));

  /** By kind, then as the server orders them. In the chosen language. */
  const outputs = computed((): AudioOutput[] => {
    const values = state.value ?? {};
    const found = Object.keys(values)
      .filter((key) => key.endsWith('.kind'))
      .map((key): AudioOutput => {
        const id = key.slice(0, -'.kind'.length);
        const integration = values[`${id}.integration`] as string | null;
        const name = String(values[`${id}.name`]);
        return {
          id,
          kind: values[key] as AudioOutput['kind'],
          name: id === DEFAULT_OUTPUT ? i18n.global.t('audio.defaultOutput') : integration === null ? name : translations.of(integration).text(name),
          available: values[`${id}.available`] === true,
          integration,
        };
      });
    return found.sort((one, other) => KINDS.indexOf(one.kind) - KINDS.indexOf(other.kind));
  });

  const defaultTargets = computed(() =>
    Object.keys(state.value ?? {})
      .filter((key) => key.startsWith(DEFAULT_TARGET))
      .map((key) => key.slice(DEFAULT_TARGET.length)),
  );
  const isDefaultChosen = computed(() => state.value?.defaultChosen === true);

  function nameOf(target: string): string {
    if (target === EVERY_CLIENT) return i18n.global.t('audio.everyClient');
    return outputs.value.find(({ id }) => id === target)?.name ?? target;
  }

  return { outputs, defaultTargets, isDefaultChosen, nameOf };
});
