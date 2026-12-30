import type { Link } from '../transports.ts';

/** One use of a link, closed by either side. */
export class FakeLink implements Link {
  readonly closed: Promise<Error | undefined>;
  isOpen = true;
  #settle!: (error: Error | undefined) => void;

  constructor() {
    this.closed = new Promise((resolve) => (this.#settle = resolve));
  }

  async close(): Promise<void> {
    this.lose(undefined);
  }

  lose(error: Error | undefined): void {
    this.isOpen = false;
    this.#settle(error);
  }
}
