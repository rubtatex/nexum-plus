import type { CommandResult, Scalar } from '@nexumplus/core/api-types';
import { computed, inject, reactive, ref, watch, type InjectionKey, type Ref } from 'vue';
import { ApiError } from '../api/client.ts';
import { commonRefusal } from '../devices/access.ts';
import { useDevice, useDevicesStore } from '../stores/devices.ts';
import { useLiveStore } from '../stores/live.ts';
import { useSafetyStore } from '../stores/safety.ts';
import { useAction } from './action.ts';

/** Provided as true around cards that are being arranged: nothing may be sent from them. */
export const FROZEN: InjectionKey<Readonly<Ref<boolean>>> = Symbol('frozen');

export type DevicePanel = ReturnType<typeof useDevicePanel>;

/**
 * What every card that drives a device needs, however it is drawn: its live state, whether and why it cannot be
 * driven, the way to send a command and what became of it. The id must not change while the component lives.
 */
export function useDevicePanel(id: string) {
  const live = useLiveStore();
  const safety = useSafetyStore();
  const devices = useDevicesStore();
  const { state, description } = useDevice(id);
  const frozen = inject(FROZEN, ref(false));

  const available = computed(() => state.value?.available === true);
  const name = computed(() => String(state.value?.name ?? description.value?.name ?? ''));
  /** The code that says why nobody can drive it at the moment. */
  const blockedBy = computed(() => {
    if (frozen.value) return 'cancelled';
    if (safety.active) return 'general_stop_active';
    if (live.isOffline) return 'unreachable';
    return available.value ? undefined : 'device_unavailable';
  });
  const disabled = computed(() => blockedBy.value !== undefined);

  const accessTo = (capability: string) => devices.accessTo(id, capability);
  /** What all its capabilities are refused for: said once, instead of under each control. */
  const refused = computed(() => commonRefusal(description.value?.capabilities ?? [], accessTo));

  async function send(capability: string, value: Scalar, durationMs: number | undefined): Promise<CommandResult> {
    if (frozen.value) throw new ApiError(0, 'cancelled', 'The card is being arranged');
    const { command } = await live.request({
      type: 'command',
      device: id,
      capability,
      ...(value !== null && { value }),
      ...(durationMs !== undefined && { durationMs }),
    });
    if (!command) throw new ApiError(0, 'unreachable', 'Unexpected answer');
    return command;
  }

  /** The last command refused. */
  const refusal = ref<ApiError>();
  function note(error: ApiError | undefined): void {
    // Nobody asked for more, or the notice of the general stop already says it.
    const isKnown = error?.code === 'cancelled' || (error?.code === 'general_stop_active' && safety.active);
    refusal.value = isKnown ? undefined : error;
  }
  watch([available, () => safety.active], () => (refusal.value = undefined));

  /** Capabilities following a pattern. */
  const playing = computed(
    () => description.value?.capabilities.filter(({ key }) => state.value?.[`pattern.${key}`] !== undefined) ?? [],
  );
  const { busy: isEnding, error: endingError, run } = useAction();
  const endPattern = (capability: string) =>
    run(async () => {
      if (!frozen.value) await live.request({ type: 'end_pattern', device: id, capability });
    });

  return reactive({
    id,
    state,
    description,
    available,
    name,
    frozen,
    blockedBy,
    disabled,
    accessTo,
    refused,
    send,
    refusal,
    note,
    playing,
    isEnding,
    endingError,
    endPattern,
  });
}
