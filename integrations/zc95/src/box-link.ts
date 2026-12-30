import { CommandRefusal, RequestQueue, TransportError, type JsonObject, type SerialConnection } from '@nexumplus/sdk';
import { parseDetail, parsePatternList, type Pattern } from './patterns.ts';
import { Decoder, encode, RESET, type Message } from './protocol.ts';

const REPLY_TIMEOUT_MS = 200;
const LIST_TIMEOUT_MS = 2_000;
const RESET_MS = 250;
const PROBE_ATTEMPTS = 3;
const MAX_MESSAGE_ID = 10_000;

/** The box answered that it will not. */
export class Refusal extends CommandRefusal {
  constructor(reason: string, asked: string) {
    super('refused', `The box refused: ${reason}`, { cause: asked });
  }
}
/** Something answers, but it is not a ZC95. */
export class NotTheBox extends Error {}

/** What is asked between two resets. */
export type Session = RequestQueue<Message>;

export interface Version {
  firmware: string;
  /** Absent before the firmware 2.0. */
  serialNumber: string | undefined;
}

/**
 * Messages with the box, one request at a time. They belong to a session: a reset ends it, with whatever was
 * asked in it, so that nothing decided before a stop can leave after it.
 */
export class BoxLink {
  readonly #connection: SerialConnection;
  readonly #onEvent: (message: Message) => void;
  #requests = new RequestQueue<Message>({ timeoutMs: REPLY_TIMEOUT_MS });
  #lastId = 0;
  #heard = false;
  /** Undefined until something worked. */
  #isIdText: boolean | undefined;

  constructor(connection: SerialConnection, onEvent: (message: Message) => void = () => {}) {
    this.#connection = connection;
    this.#onEvent = onEvent;
    const decoder = new Decoder((message) => {
      if (!this.#requests.receive(message) && message.MsgId === -1) this.#onEvent(message);
    });
    connection.onData((data) => {
      this.#heard = true;
      decoder.push(data);
    });
    void connection.closed.then((error) => this.#requests.close(error));
  }

  get session(): Session {
    return this.#requests;
  }

  /**
   * Stops whatever runs, without waiting for anything, then makes sure of it: this question is only answered
   * well by a box that runs nothing. Resolves with that answer.
   */
  async reset(attempts = 2): Promise<Version> {
    this.#requests.close(new Error('Dropped: the box is being reset'));
    const requests = (this.#requests = new RequestQueue<Message>({ timeoutMs: REPLY_TIMEOUT_MS }));
    await this.#connection.write(RESET);
    await new Promise((resolve) => setTimeout(resolve, RESET_MS));
    for (let attempt = 1; ; attempt += 1) {
      try {
        return toVersion(await this.ask('GetVersion', 'VersionDetails', {}, { session: requests }));
      } catch (error) {
        if (attempt >= attempts || !isTimeout(error)) throw error;
      }
    }
  }

  /** The only thing ever sent to a port that may be another device. */
  async identify(): Promise<Version> {
    this.#heard = false;
    try {
      return await this.reset(PROBE_ATTEMPTS);
    } catch (error) {
      if (error instanceof Refusal || (this.#heard && isTimeout(error))) throw new NotTheBox('What answers is not a ZC95');
      throw error;
    }
  }

  /** Only while nothing runs. */
  async readPatterns(): Promise<Pattern[]> {
    const { Patterns: list } = await this.ask('GetPatterns', 'PatternList', {}, { timeoutMs: LIST_TIMEOUT_MS });
    const patterns: Pattern[] = [];
    for (const { id, name } of parsePatternList(list)) {
      patterns.push({ id, name, ...parseDetail(await this.#readDetail(id)) });
    }
    return patterns;
  }

  /**
   * `fields` may be a function, called when the message leaves. Without a session, that of the moment.
   * Rejects with `Refusal` when the box says no.
   */
  async ask(
    type: string,
    replyType: string,
    fields: JsonObject | (() => JsonObject) = {},
    { session = this.#requests, timeoutMs = REPLY_TIMEOUT_MS }: { session?: Session; timeoutMs?: number } = {},
  ): Promise<Message> {
    const id = (this.#lastId = (this.#lastId % MAX_MESSAGE_ID) + 1);
    const reply = await session.ask(
      () => {
        const content = typeof fields === 'function' ? fields() : fields;
        return this.#connection.write(encode({ Type: type, MsgId: id, ...content }));
      },
      // An error may come under another type than the one expected.
      { timeoutMs, isReply: (message) => message.MsgId === id && (message.Type === replyType || message.Result === 'ERROR') },
    );
    if (reply.Result !== 'OK') {
      const reason = typeof reply.Error === 'string' ? reply.Error : 'no reason given';
      throw new Refusal(reason, type);
    }
    return reply;
  }

  /** The documentation shows a number, programs that work send text: whichever the box takes is kept. */
  async #readDetail(id: number): Promise<Message | Record<string, never>> {
    const read = (isText: boolean) => this.ask('GetPatternDetail', 'PatternDetail', { Id: isText ? `${id}` : id });
    if (this.#isIdText !== undefined) {
      try {
        return await read(this.#isIdText);
      } catch (error) {
        // The pattern can still be started, without its settings.
        if (error instanceof Refusal) return {};
        throw error;
      }
    }
    for (const isText of [false, true]) {
      try {
        const detail = await read(isText);
        this.#isIdText = isText;
        return detail;
      } catch (error) {
        if (error instanceof Refusal || (isTimeout(error) && !isText)) continue;
        throw error;
      }
    }
    return {};
  }
}

function toVersion({ ZC95: firmware, SerialNo: serialNumber }: Message): Version {
  if (typeof firmware !== 'string') throw new NotTheBox('What answers is not a ZC95');
  return { firmware, serialNumber: typeof serialNumber === 'string' && serialNumber ? serialNumber : undefined };
}

export function isTimeout(error: unknown): boolean {
  return error instanceof TransportError && error.code === 'timeout';
}
