import type { CommandResult, Scalar } from '@nexumplus/core/api-types';
import { onScopeDispose, ref, watch } from 'vue';
import { ApiError } from '../api/client.ts';
import { Pacer } from './pacer.ts';

/** The live value may follow the result by a patch. */
const SETTLE_MS = 500;
/** Added to the time a rise should take. */
const RISE_MARGIN_MS = 1_500;

export interface DriveOptions {
  value: () => Scalar;
  /** Highest rise per second in force. */
  maxRise: () => number | null;
  send: (value: Scalar, durationMs: number | undefined) => Promise<CommandResult>;
  /** Called with undefined when a command succeeds. */
  onError: (error: ApiError | undefined) => void;
}

/** Sends the commands of one capability, and remembers what was asked until the device is there. */
export function useDrive({ value, maxRise, send, onError }: DriveOptions) {
  /** What was asked, limits applied, while the live value differs. */
  const target = ref<Scalar>();
  const busy = ref(false);
  let latest = 0;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  const pacer = new Pacer<{ value: Scalar; durationMs: number | undefined }>(
    (command) => void deliver(command.value, command.durationMs),
  );

  function forget(): void {
    clearTimeout(expiry);
    target.value = undefined;
  }

  function forgetAfter(delayMs: number): void {
    clearTimeout(expiry);
    expiry = setTimeout(forget, delayMs);
  }

  watch(value, (current) => {
    if (current === target.value && !busy.value) forget();
  });

  async function deliver(asked: Scalar, durationMs: number | undefined): Promise<void> {
    const number = (latest += 1);
    busy.value = true;
    try {
      const { applied, delivery } = await send(asked, durationMs);
      // An older command says nothing about where things are going.
      if (number !== latest) return;
      busy.value = false;
      onError(undefined);
      // The user may have moved on since, with a value still waiting for its turn.
      if (target.value !== asked) return;
      // Another client took over.
      if (delivery === 'superseded') return forget();
      if (applied === value() || applied === null) return forget();
      target.value = applied;
      const rise = delivery === 'ramping' ? maxRise() : null;
      const distance = Math.abs(Number(applied) - Number(value() ?? 0));
      forgetAfter(rise ? (distance / rise) * 1_000 + RISE_MARGIN_MS : SETTLE_MS);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (number !== latest) return;
      busy.value = false;
      pacer.cancel();
      forget();
      onError(error);
    }
  }

  function drive(asked: Scalar, durationMs?: number): void {
    clearTimeout(expiry);
    target.value = asked;
    pacer.push({ value: asked, durationMs });
  }

  /** Nothing more leaves: the control was disabled. */
  function cancel(): void {
    latest += 1;
    busy.value = false;
    pacer.cancel();
    forget();
  }

  onScopeDispose(cancel);
  return { target, busy, drive, cancel };
}
