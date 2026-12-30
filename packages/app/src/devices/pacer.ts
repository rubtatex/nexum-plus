/** The server supersedes what it cannot send yet; this only avoids sending it dozens a second. */
const INTERVAL_MS = 100;

/** Passes the first value on at once, then at most one per interval: always the latest. */
export class Pacer<T> {
  readonly #send: (value: T) => void;
  #latest: { value: T } | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(send: (value: T) => void) {
    this.#send = send;
  }

  push(value: T): void {
    if (this.#timer !== undefined) {
      this.#latest = { value };
      return;
    }
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      const latest = this.#latest;
      this.#latest = undefined;
      if (latest) this.push(latest.value);
    }, INTERVAL_MS);
    this.#send(value);
  }

  /** Forgets what has not been passed on. */
  cancel(): void {
    this.#latest = undefined;
  }
}
