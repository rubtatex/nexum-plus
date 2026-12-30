import { vi } from 'vitest';

/** Lets watchers and answered requests run, with fake timers. */
export const flushPromises = () => vi.advanceTimersByTimeAsync(0);
