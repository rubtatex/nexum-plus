import { SerialLines, TransportError, type SerialConnection } from '@nexumplus/sdk';
import { LINE_FORMAT, parseStatus, READ_STATUS, type Status } from './protocol.ts';

const PROBE_TIMEOUT_MS = 1_000;
const REPLY_TIMEOUT_MS = 250;
/** After an answer that did not come: a late one must not be taken for the next. */
const DRAIN_MS = 100;

/** Something answers, but it is not a 2B. */
export class NotTheBox extends Error {}

/** One command, one answer, and that answer is always the whole status. */
export class BoxLink {
  readonly #lines: SerialLines;
  #last: Promise<unknown> = Promise.resolve();
  #generation = 0;
  #isLate = false;
  #heard = false;

  constructor(connection: SerialConnection) {
    this.#lines = new SerialLines(connection, { ...LINE_FORMAT, onLine: () => (this.#heard = true) });
  }

  /** Reads the status of a port just opened. The only thing ever sent to a port that may be another device. */
  async identify(): Promise<Status> {
    try {
      return await this.#ask(READ_STATUS, PROBE_TIMEOUT_MS);
    } catch (error) {
      if (this.#heard && isTimeout(error)) throw new NotTheBox('What answers is not a 2B');
      throw error;
    }
  }

  exchange(line: string): Promise<Status> {
    const generation = this.#generation;
    return this.#inTurn(async () => {
      if (this.#isLate) await new Promise((resolve) => setTimeout(resolve, DRAIN_MS));
      if (generation !== this.#generation) throw new Error('Dropped: the box is being stopped');
      return this.#ask(line, REPLY_TIMEOUT_MS);
    });
  }

  /** Goes before everything that waits, which is dropped. Only the answer under way is waited for. */
  exchangeNow(line: string): Promise<Status> {
    this.#generation += 1;
    return this.#inTurn(() => this.#ask(line, REPLY_TIMEOUT_MS));
  }

  #inTurn(work: () => Promise<Status>): Promise<Status> {
    const turn = this.#last.then(work);
    this.#last = turn.catch(() => {});
    return turn;
  }

  async #ask(line: string, timeoutMs: number): Promise<Status> {
    try {
      const reply = await this.#lines.ask(line, { timeoutMs, isReply: (text) => parseStatus(text) !== undefined });
      this.#isLate = false;
      return parseStatus(reply)!;
    } catch (error) {
      this.#isLate = isTimeout(error);
      throw error;
    }
  }
}

function isTimeout(error: unknown): boolean {
  return error instanceof TransportError && error.code === 'timeout';
}
