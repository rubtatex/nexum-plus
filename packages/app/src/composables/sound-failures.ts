import type { TopicState } from '@nexumplus/core/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAudioStore } from '../stores/audio.ts';

const PREFIX = 'sound.';
const FAILURES = ['unavailable', 'blocked', 'failed'] as const;

/** Where the last sound of a device was not heard, and why. Undefined when it was everywhere. */
export function useSoundFailures(state: () => TopicState | undefined) {
  const { t } = useI18n();
  const audio = useAudioStore();
  return computed(() => {
    const failed = Object.entries(state() ?? {}).flatMap(([key, value]) => {
      const reason = FAILURES.find((failure) => failure === value);
      return key.startsWith(PREFIX) && reason ? [t(`audio.failures.${reason}`, { name: audio.nameOf(key.slice(PREFIX.length)) })] : [];
    });
    return failed.length > 0 ? failed.join(' ') : undefined;
  });
}
