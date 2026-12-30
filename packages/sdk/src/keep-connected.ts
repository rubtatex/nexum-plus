export interface KeepConnectedOptions {
  /** The signal of the entry: aborting it ends everything. */
  signal: AbortSignal;
  /**
   * Opens the link. Resolves once it works, with a promise that settles when it is lost. Rejects when
   * the device cannot be reached. A connection given by a transport is such an object.
   */
  connect: (signal: AbortSignal) => Promise<{ closed: Promise<unknown> }>;
  /** Called for every failed attempt and every loss that carries an error. */
  onError?: (error: unknown) => void;
  /** Delay after the first failure, doubled after each one. */
  minDelayMs?: number;
  maxDelayMs?: number;
}

/** Connects, and again each time the link is lost, waiting longer after each failure. Never throws. */
export async function keepConnected(options: KeepConnectedOptions): Promise<void> {
  const { signal, connect, onError, minDelayMs = 1_000, maxDelayMs = 60_000 } = options;
  let delay = minDelayMs;
  while (!signal.aborted) {
    try {
      const { closed } = await connect(signal);
      delay = minDelayMs;
      const reason = await closed;
      if (reason instanceof Error && !signal.aborted) onError?.(reason);
    } catch (error) {
      if (!signal.aborted) onError?.(error);
    }
    await pause(delay, signal);
    delay = Math.min(delay * 2, maxDelayMs);
  }
}

function pause(durationMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, durationMs);
    signal.addEventListener('abort', finish);
  });
}
