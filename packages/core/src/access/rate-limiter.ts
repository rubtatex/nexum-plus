interface Window {
  count: number;
  resetAt: number;
}

/** Fixed-window attempt counter kept in memory. */
export class RateLimiter {
  readonly #windows = new Map<string, Window>();
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #maxKeys: number;

  constructor(options: { limit: number; windowMs: number; maxKeys?: number }) {
    this.#limit = options.limit;
    this.#windowMs = options.windowMs;
    this.#maxKeys = options.maxKeys ?? 10_000;
  }

  /** Counts one attempt. Returns 0 when allowed, otherwise the milliseconds to wait. */
  consume(key: string): number {
    const now = Date.now();
    let window = this.#windows.get(key);
    if (!window || window.resetAt <= now) {
      this.#makeRoom(now);
      window = { count: 0, resetAt: now + this.#windowMs };
      this.#windows.set(key, window);
    }
    if (window.count >= this.#limit) return window.resetAt - now;
    window.count += 1;
    return 0;
  }

  reset(key: string): void {
    this.#windows.delete(key);
  }

  #makeRoom(now: number): void {
    if (this.#windows.size < this.#maxKeys) return;
    for (const [key, window] of this.#windows) {
      if (window.resetAt <= now) this.#windows.delete(key);
    }
    const oldest = this.#windows.keys().next();
    if (this.#windows.size >= this.#maxKeys && !oldest.done) this.#windows.delete(oldest.value);
  }
}
