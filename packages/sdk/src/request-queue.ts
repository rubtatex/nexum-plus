import { TransportError } from './transports.ts';

export interface RequestOptions<Reply> {
  /** Which message answers. The first one received by default. */
  isReply?: (message: Reply) => boolean;
  /** 1 second by default. */
  timeoutMs?: number;
}

interface Pending<Reply> {
  isReply: (message: Reply) => boolean;
  resolve: (reply: Reply) => void;
  reject: (error: unknown) => void;
}

/**
 * For a device that answers each request over a link where everything else comes too: requests leave one
 * after the other, each once the previous one was answered. Give every message received to `receive`.
 */
export class RequestQueue<Reply> {
  readonly #defaultTimeoutMs: number;
  #last: Promise<unknown> = Promise.resolve();
  #pending: Pending<Reply> | undefined;
  #error: Error | undefined;

  constructor({ timeoutMs = 1_000 }: { timeoutMs?: number } = {}) {
    this.#defaultTimeoutMs = timeoutMs;
  }

  /** Rejects with `timeout` when nothing answers: the next request then leaves anyway. */
  ask(send: () => Promise<void>, options: RequestOptions<Reply> = {}): Promise<Reply> {
    const reply = this.#last.then(() => this.#ask(send, options));
    this.#last = reply.catch(() => {});
    return reply;
  }

  /** True when the message answered a request; false when the device said it by itself. */
  receive(message: Reply): boolean {
    if (!this.#pending?.isReply(message)) return false;
    this.#pending.resolve(message);
    return true;
  }

  /** Rejects what is waiting and whatever is asked from now on. Call it when the link is lost. */
  close(error: Error = new TransportError('closed', 'The link is closed')): void {
    this.#error ??= error;
    this.#pending?.reject(this.#error);
  }

  async #ask(send: () => Promise<void>, { isReply = () => true, timeoutMs }: RequestOptions<Reply>): Promise<Reply> {
    if (this.#error) throw this.#error;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<Reply>((resolve, reject) => {
        // Before sending: a fake, or a fast device, may answer at once.
        this.#pending = { isReply, resolve, reject };
        timer = setTimeout(
          () => reject(new TransportError('timeout', 'The device did not answer in time')),
          timeoutMs ?? this.#defaultTimeoutMs,
        );
        send().catch(reject);
      });
    } finally {
      clearTimeout(timer);
      this.#pending = undefined;
    }
  }
}
