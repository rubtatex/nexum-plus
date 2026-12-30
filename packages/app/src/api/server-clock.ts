/** The `Date` header has no fraction, and Node may keep it for a second. */
const DATE_PRECISION_MS = 1_500;

/**
 * What time it is for the server, whose clock may be far from the one of the browser: a Raspberry Pi without a
 * network has no time of its own. Whatever the server dates was over when it arrived: the latest such moment
 * is the best guess.
 */
export class ServerClock {
  #offset: number | undefined;

  /** A moment the server has just told. */
  note(moment: number, receivedAt = Date.now()): void {
    if (Number.isNaN(moment)) return;
    const offset = moment - receivedAt;
    if (this.#offset === undefined || offset > this.#offset) this.#offset = offset;
  }

  /** The date of an answer, which also tells when a clock was put back. */
  noteDate(moment: number, sentAt: number, receivedAt = Date.now()): void {
    if (Number.isNaN(moment)) return;
    if (this.#offset !== undefined && this.#offset > moment + DATE_PRECISION_MS - sentAt) this.#offset = undefined;
    this.note(moment, receivedAt);
  }

  now(): number {
    return Date.now() + (this.#offset ?? 0);
  }
}

export const serverClock = new ServerClock();
