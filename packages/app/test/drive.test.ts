import type { CommandResult, Scalar } from '@nexumplus/core/api-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, ref } from 'vue';
import { ApiError } from '../src/api/client.ts';
import { useDrive } from '../src/devices/drive.ts';
import { flushPromises } from './flush.ts';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function start() {
  const value = ref<Scalar>(0);
  const answers: { resolve: (result: Partial<CommandResult>) => void; reject: (error: unknown) => void }[] = [];
  const send = vi.fn(
    (asked: Scalar, durationMs: number | undefined) =>
      new Promise<CommandResult>((resolve, reject) => {
        const base = { device: 'd', capability: 'c', requested: asked, durationMs: durationMs ?? null };
        answers.push({
          resolve: (result) =>
            resolve({ ...base, applied: asked, limited: false, limitedBy: null, delivery: 'confirmed', ...result }),
          reject,
        });
      }),
  );
  const onError = vi.fn();
  const scope = effectScope();
  const drive = scope.run(() => useDrive({ value: () => value.value, maxRise: () => 50, send, onError }))!;
  return { value, answers, send, onError, scope, ...drive };
}
const sentValues = (send: ReturnType<typeof start>['send']) => send.mock.calls.map(([asked]) => asked);

describe('driving a capability', () => {
  it('sends the first value of a drag at once, then the latest ten times a second', async () => {
    const { drive, send } = start();
    for (let value = 1; value <= 60; value += 1) {
      drive(value);
      await vi.advanceTimersByTimeAsync(10);
    }
    await vi.advanceTimersByTimeAsync(1_000);
    expect(send.mock.calls.length).toBeLessThanOrEqual(8);
    expect(sentValues(send).at(0)).toBe(1);
    expect(sentValues(send).at(-1)).toBe(60);
  });

  it('keeps the target while the device rises to it', async () => {
    const { value, answers, target, drive } = start();
    drive(40);
    answers[0]!.resolve({ delivery: 'ramping' });
    await flushPromises();
    value.value = 20;
    await flushPromises();
    expect(target.value).toBe(40);
    value.value = 40;
    await flushPromises();
    expect(target.value).toBeUndefined();
  });

  it('gives up a target the device never reaches', async () => {
    const { answers, target, drive } = start();
    drive(40);
    answers[0]!.resolve({ delivery: 'ramping' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(target.value).toBe(40);
    await vi.advanceTimersByTimeAsync(500);
    expect(target.value).toBeUndefined();
  });

  it('shows the value a limit left, not the one asked for', async () => {
    const { answers, target, drive } = start();
    drive(80);
    answers[0]!.resolve({ applied: 60, limited: true, delivery: 'ramping' });
    await flushPromises();
    expect(target.value).toBe(60);
  });

  it('disregards the answer to an older command, and takes a superseded one as normal', async () => {
    const { answers, target, drive, onError } = start();
    drive(10);
    await vi.advanceTimersByTimeAsync(100);
    drive(20);
    answers[0]!.reject(new ApiError(0, 'delivery_failed', ''));
    await flushPromises();
    expect(target.value).toBe(20);
    answers[1]!.resolve({ delivery: 'superseded' });
    await flushPromises();
    expect(target.value).toBeUndefined();
    expect(onError.mock.calls).toEqual([[undefined]]);
  });

  it('reports a refused command and forgets what it asked', async () => {
    const { answers, target, busy, drive, onError } = start();
    drive(10);
    expect(busy.value).toBe(true);
    const error = new ApiError(0, 'general_stop_active', '');
    answers[0]!.reject(error);
    await flushPromises();
    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    expect(target.value).toBeUndefined();
    expect(busy.value).toBe(false);
  });

  it('sends nothing more once cancelled', async () => {
    const { send, target, drive, cancel } = start();
    drive(10);
    drive(90);
    cancel();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sentValues(send)).toEqual([10]);
    expect(target.value).toBeUndefined();
  });
});
