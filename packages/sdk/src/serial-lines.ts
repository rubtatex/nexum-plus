import { RequestQueue, type RequestOptions } from './request-queue.ts';
import { TransportError, type SerialConnection } from './transports.ts';

/** Far above any status line: whoever sends more is not speaking this protocol. */
const MAX_LINE_LENGTH = 4_096;

export interface SerialLinesOptions {
  /** What ends a line received. `\n` by default; a `\r` left before it is dropped. */
  separator?: string;
  /** What is added to a line sent. Same as `separator` by default. */
  ending?: string;
  /** How long a reply may take. 1 second by default. */
  timeoutMs?: number;
  /** Lines that answer nothing. */
  onLine?: (line: string) => void;
}

/** A serial port where both sides speak in lines of text. */
export class SerialLines {
  readonly #connection: SerialConnection;
  readonly #separator: string;
  readonly #ending: string;
  readonly #onLine: ((line: string) => void) | undefined;
  readonly #requests: RequestQueue<string>;
  #received = '';

  constructor(connection: SerialConnection, options: SerialLinesOptions = {}) {
    const { separator = '\n', ending = separator, timeoutMs, onLine } = options;
    this.#connection = connection;
    this.#separator = separator;
    this.#ending = ending;
    this.#onLine = onLine;
    this.#requests = new RequestQueue(timeoutMs === undefined ? {} : { timeoutMs });
    connection.onData((data) => this.#receive(data));
    void connection.closed.then((error) =>
      this.#requests.close(error ?? new TransportError('closed', 'The port is closed')),
    );
  }

  /** Sends a line that has no reply. */
  send(line: string): Promise<void> {
    return this.#connection.write(line + this.#ending);
  }

  /** Sends a line and gives the reply. Requests wait for each other. */
  ask(line: string, options?: RequestOptions<string>): Promise<string> {
    return this.#requests.ask(() => this.send(line), options);
  }

  #receive(data: Uint8Array): void {
    // Latin-1: one character per byte.
    this.#received += Array.from(data, (byte) => String.fromCharCode(byte)).join('');
    const lines = this.#received.split(this.#separator);
    this.#received = (lines.pop() ?? '').slice(-MAX_LINE_LENGTH);
    for (const line of lines) {
      const text = line.endsWith('\r') ? line.slice(0, -1) : line;
      if (!this.#requests.receive(text)) this.#onLine?.(text);
    }
  }
}
