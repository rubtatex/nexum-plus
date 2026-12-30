import type { Automation, AutomationDetails } from '@nexumplus/core/api-types';
import { computed, reactive, ref, shallowRef } from 'vue';
import { useAutomationsStore } from '../stores/automations.ts';
import { useLiveStore } from '../stores/live.ts';
import { useSafetyStore } from '../stores/safety.ts';
import { useSessionStore } from '../stores/session.ts';
import { useAction } from './action.ts';

/** Asked once, before anything critical may leave its safe value. */
export const isAskedFirst = ({ confirm }: Pick<Automation, 'confirm'>): boolean => confirm.length > 0;

/** Starting and stopping one automation, the same way wherever it is shown. */
export function useAutomationRun(id: () => string) {
  const { api } = useSessionStore();
  const automations = useAutomationsStore();
  const live = useLiveStore();
  const safety = useSafetyStore();
  const { busy, error, run } = useAction();

  const info = computed(() => automations.infoOf(id()));
  const isRunning = computed(() => info.value?.running === true);
  const mayStart = computed(() => info.value !== undefined && !isRunning.value && info.value.startRefusal === null);
  const mayStop = computed(() => isRunning.value && automations.read.get(id())?.mayStop === true);
  const disabled = computed(() => live.isOffline || safety.active);

  const isAsking = ref(false);
  /** What the question is about: what it was when it was asked. */
  const asked = shallowRef<AutomationDetails>();

  /** With the revision, so that nothing else than what was read is started. */
  const send = async ({ id: automation, revision }: Pick<Automation, 'id' | 'revision'>) =>
    void (await api.automations.start(automation, { revision }));

  const start = () =>
    run(async () => {
      // Read now: a device may have become critical since the list was.
      const automation = await api.automations.read(id());
      if (!isAskedFirst(automation)) return send(automation);
      asked.value = automation;
      isAsking.value = true;
    });
  const setAsking = (isOpen: boolean) => void (isAsking.value = isOpen);
  const confirm = async () => {
    if (asked.value) await send(asked.value);
  };
  const stop = () => run(async () => void (await api.automations.stop(id())));

  return reactive({ info, isRunning, mayStart, mayStop, disabled, busy, error, isAsking, asked, setAsking, start, confirm, stop });
}
