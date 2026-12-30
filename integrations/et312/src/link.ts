import { RequestQueue, TransportError, type SerialConnection } from '@nexumplus/sdk';
import {
  ADDRESS,
  encrypt,
  HANDSHAKE,
  keyRequest,
  MODEL_ET312,
  readRequest,
  REPLY,
  takeReply,
  toKey,
  writeRequest,
} from './protocol.ts';

const REPLY_MS = 250;
const HANDSHAKE_MS = 100;
/** The rest of the longest message, 11 bytes, then one to be answered. */
const HANDSHAKE_ATTEMPTS = 12;

/** Something speaks the protocol, but is another model. */
export class NotAnEt312 extends Error {
  override readonly name = 'NotAnEt312';
}

/** Reads and writes the memory of the box. One request at a time, each tried twice. */
export class Et312Link {
  /** Why it was closed, when the box stopped answering. */
  failure: Error | undefined;
  readonly #connection: SerialConnection;
  readonly #replies = new RequestQueue<number[]>({ timeoutMs: REPLY_MS });
  readonly #received: number[] = [];
  /** 0 as long as the box takes bytes as they are. */
  #key = 0;
  #last: Promise<unknown> = Promise.resolve();

  constructor(connection: SerialConnection) {
    this.#connection = connection;
    connection.onData((data) => {
      this.#received.push(...data);
      for (let reply = takeReply(this.#received); reply; reply = takeReply(this.#received)) this.#replies.receive(reply);
    });
    void connection.closed.then((error) => this.#replies.close(error));
  }

  get key(): number {
    return this.#key;
  }

  /**
   * Finds which of these keys the box expects. It keeps the last one until it is turned off, so one it was
   * given before must be tried. The same byte sent several times is never a valid request, whatever the
   * key: a wrong one changes nothing.
   */
  async open(keys: readonly number[]): Promise<void> {
    for (const key of new Set(keys)) {
      this.#key = key;
      if (!(await this.#synchronise())) continue;
      try {
        const [, model] = await this.#ask(readRequest(ADDRESS.model), REPLY.value);
        if (model !== MODEL_ET312) throw new NotAnEt312('Not an ET-312');
        return;
      } catch (error) {
        if (!isTimeout(error)) throw error;
      }
    }
    throw new TransportError('timeout', 'No ET-312 answers');
  }

  /** Needed before the first write. Never asked twice: the answer to a lost request could not be known. */
  async exchangeKey(): Promise<number> {
    const [, boxKey = 0] = await this.#inTurn(() => this.#ask(keyRequest(), REPLY.key));
    this.#key = toKey(boxKey);
    return this.#key;
  }

  /** So that the next program can connect without the box being turned off. */
  async forgetKey(): Promise<void> {
    if (this.#key === 0) return;
    await this.write(ADDRESS.key, [0]);
    this.#key = 0;
  }

  async read(address: number): Promise<number> {
    const [, value = 0] = await this.#request(readRequest(address), REPLY.value);
    return value;
  }

  async write(address: number, values: readonly number[]): Promise<void> {
    await this.#request(writeRequest(address, values), REPLY.written);
  }

  #request(bytes: readonly number[], reply: number): Promise<number[]> {
    return this.#inTurn(async () => {
      try {
        return await this.#ask(bytes, reply);
      } catch (error) {
        if (!isTimeout(error)) throw error;
      }
      try {
        if (await this.#synchronise()) return await this.#ask(bytes, reply);
      } catch (error) {
        if (!isTimeout(error)) throw error;
      }
      this.failure = new TransportError('timeout', 'The box no longer answers');
      await this.#connection.close();
      throw this.failure;
    });
  }

  /** The box answers in order: whatever comes late is over once it says that it is ready. */
  async #synchronise(): Promise<boolean> {
    for (let attempt = 0; attempt < HANDSHAKE_ATTEMPTS; attempt += 1) {
      this.#received.length = 0;
      try {
        await this.#ask([HANDSHAKE], REPLY.ready, HANDSHAKE_MS);
        return true;
      } catch (error) {
        if (!isTimeout(error)) throw error;
      }
    }
    return false;
  }

  #ask(bytes: readonly number[], reply: number, timeoutMs = REPLY_MS): Promise<number[]> {
    return this.#replies.ask(() => this.#connection.write(encrypt(bytes, this.#key)), {
      isReply: ([first]) => first === reply,
      timeoutMs,
    });
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#last.then(work);
    this.#last = result.catch(() => {});
    return result;
  }
}

const isTimeout = (error: unknown) => error instanceof TransportError && error.code === 'timeout';
