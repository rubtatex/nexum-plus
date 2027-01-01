/** Why an output did not play a sound. `blocked`: the browser waits for a click before it makes any. */
export type OutputFailureCode = 'unavailable' | 'blocked' | 'failed';

export class OutputFailure extends Error {
  readonly code: OutputFailureCode;

  constructor(code: OutputFailureCode, message: string) {
    super(message);
    this.name = 'OutputFailure';
    this.code = code;
  }
}

/** One sound on one output. */
export interface Playback {
  /** Resolves once it was made silent, as far as the server can tell. Never rejects. */
  stop: () => Promise<void>;
  /** Rejects with an `OutputFailure` when it could not be played to its end. */
  readonly ended: Promise<void>;
}

/** A `Playback.ended` that others settle. */
export function deferEnd() {
  let end!: () => void;
  let fail!: (failure: OutputFailure) => void;
  const ended = new Promise<void>((resolve, reject) => {
    end = resolve;
    fail = reject;
  });
  // Whoever plays may have stopped waiting.
  ended.catch(() => {});
  return { ended, end, fail };
}
