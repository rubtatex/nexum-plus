import { constants, createContext, Script } from 'node:vm';

/**
 * The process one script runs in, started by `script-process.ts` and by nothing else. It has no permission on the
 * machine, no environment, and compiles no text besides the two scripts below. It only holds two streams: calls
 * leave by the output and answers come by the input, one JSON value per line. The server trusts none of it.
 *
 * Nothing of this side may ever reach the script: from any of its objects one could walk back to `process`.
 */

/** What the script is given to talk to: texts only. */
type Send = (text: string) => void;
interface Inside {
  receive: (text: string) => void;
  start: (main: unknown) => void;
  fail: (reason: unknown) => void;
}

/**
 * Runs inside the context of the script, before it. Its text is compiled there: it can use nothing from this file.
 * It keeps what it relies on, as the script may replace any part of the language.
 */
function prelude(send: Send, maxPending: number): Inside {
  'use strict';
  const { parse, stringify } = JSON;
  const { freeze, defineProperty, getOwnPropertyNames, getPrototypeOf } = Object;
  const { random: draw, floor, round, min, max } = Math;
  const InnerError = Error;
  const InnerPromise = Promise;
  const toText = String;
  const all = globalThis as unknown as Record<string, unknown>;

  // Memory outside the limited heap, and what a rule-abiding script has no use for.
  const typedArray: unknown = getPrototypeOf(Int8Array);
  for (const name of getOwnPropertyNames(all)) {
    const value = all[name];
    if (typeof value === 'function' && getPrototypeOf(value) === typedArray) delete all[name];
  }
  for (const name of ['ArrayBuffer', 'SharedArrayBuffer', 'DataView', 'Atomics', 'WebAssembly', 'Intl', 'console', 'WeakRef', 'FinalizationRegistry']) {
    delete all[name];
  }
  // A hook that is given the frames of whoever called.
  defineProperty(InnerError, 'prepareStackTrace', { value: undefined, writable: false, configurable: false });

  const raise = (message: string, code: string): never => {
    const error = new InnerError(message) as Error & { code: string };
    error.code = code;
    throw error;
  };
  defineProperty(Math, 'random', {
    value: () => raise('Use random(min, max): a draw is shown to whoever follows the automation', 'not_available'),
  });

  /** An error of the other side, which may be thrown when the stack is full, must not come through. */
  const say = (message: unknown): void => {
    let isSent = false;
    try {
      send(stringify(message));
      isSent = true;
    } catch {
      // Told below, with an error of this side.
    }
    if (!isSent) raise('This could not be sent: too deep, or not plain data', 'invalid_call');
  };

  const pending: Record<number, { resolve: (value: unknown) => void; reject: (error: unknown) => void }> = { __proto__: null } as never;
  let count = 0;
  let lastId = 0;
  let isOver = false;
  let drawn: number[] = [];

  const call = (op: string, args: unknown): Promise<unknown> => {
    if (count >= maxPending) raise(`At most ${maxPending} things at once: await them`, 'too_many_calls');
    lastId += 1;
    const id = lastId;
    const values = drawn;
    drawn = [];
    const answer = new InnerPromise((resolve, reject) => {
      pending[id] = { resolve, reject };
    });
    count += 1;
    try {
      say({ type: 'call', id, op, args, drawn: values });
    } catch (error) {
      delete pending[id];
      count -= 1;
      throw error;
    }
    return answer;
  };

  const toMs = (value: unknown): number => {
    const parts = typeof value === 'string' && value !== '' ? /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+)ms)?$/.exec(value) : null;
    if (!parts) return raise(`"${toText(value)}" is not a duration, such as "1m30s"`, 'invalid_duration');
    return round(+(parts[1] ?? 0) * 3_600_000 + +(parts[2] ?? 0) * 60_000 + +(parts[3] ?? 0) * 1_000 + +(parts[4] ?? 0));
  };

  const api = {
    random: (from: unknown, to: unknown, step: unknown = 1): number => {
      const isTime = typeof from === 'string' || typeof to === 'string';
      const [a, b] = isTime ? [toMs(from), toMs(to)] : [from as number, to as number];
      if (typeof a !== 'number' || typeof b !== 'number' || typeof step !== 'number' || !(b >= a) || !(step > 0)) {
        return raise('random(min, max, step) takes numbers, or two durations', 'invalid_call');
      }
      const count = floor((b - a) / step + 1e-9) + 1;
      const value = min(b, +(a + floor(draw() * count) * step).toPrecision(12));
      if (drawn.length < 16) drawn[drawn.length] = value;
      return value;
    },
    wait: (duration: unknown, options?: unknown) => call('wait', { duration, options }),
    waitUntil: (condition: unknown, options?: unknown) => call('waitUntil', { condition, options }),
    set: (target: unknown, value: unknown, options?: unknown) => call('set', { target, value, options }),
    act: (target: unknown, options?: unknown) => call('act', { target, options }),
    play: (target: unknown, pattern: unknown, options?: unknown) => call('play', { target, pattern, options }),
    endPattern: (target: unknown, options?: unknown) => call('endPattern', { target, options }),
    capability: (target: unknown) => call('capability', { target }),
    attribute: (target: unknown) => call('attribute', { target }),
    isAvailable: (device: unknown) => call('isAvailable', { device }),
    announce: (next: unknown) => call('announce', { next }),
    log: (text: unknown) => call('log', { text: toText(text) }),
    finish: (how: unknown = 'as_is') => call('finish', { how }),
  };
  for (const [name, value] of Object.entries(api)) {
    defineProperty(all, name, { value: freeze(value), writable: false, configurable: false, enumerable: true });
  }

  const describe = (reason: unknown): { message: string; code: string | null; line: number | null } => {
    try {
      const { message, code, stack, name } = (reason ?? {}) as Partial<Error & { code: string }>;
      const text = typeof message === 'string' ? `${toText(name ?? 'Error')}: ${message}` : toText(reason);
      const line = /\bscript:(\d+)/.exec(typeof stack === 'string' ? stack : '')?.[1];
      return { message: text.slice(0, 500), code: typeof code === 'string' ? code.slice(0, 64) : null, line: line ? +line : null };
    } catch {
      return { message: 'The script threw something that cannot be read', code: null, line: null };
    }
  };
  const end = (message: object) => {
    if (isOver) return;
    isOver = true;
    say(message);
  };
  const fail = (reason: unknown) => end({ type: 'failed', ...describe(reason) });

  return {
    receive: (text) => {
      const { id, ok, value, error } = parse(text) as { id: number; ok: boolean; value: unknown; error: { code: string; message: string } };
      const waiting = pending[id];
      if (!waiting) return;
      delete pending[id];
      count = max(0, count - 1);
      if (ok) {
        waiting.resolve(value);
        return;
      }
      const refusal = new InnerError(error.message) as Error & { code: string };
      refusal.code = error.code;
      waiting.reject(refusal);
    },
    start: (main) => {
      void (async () => {
        try {
          await (main as () => Promise<void>)();
        } catch (error) {
          fail(error);
          return;
        }
        end({ type: 'done' });
      })();
    },
    fail,
  };
}

const { stdin, stdout } = process;
const leave = process.exit.bind(process);
const onUnhandled = process.on.bind(process, 'unhandledRejection') as (listener: (reason: unknown) => void) => void;
const write = (text: string) => void stdout.write(`${text}\n`);

// Second wall: whoever got here all the same finds a process that can do nothing to another one.
for (const name of ['kill', '_kill', '_debugProcess', '_debugEnd', 'binding', '_linkedBinding', 'dlopen', 'getBuiltinModule', 'mainModule', 'report', 'argv', 'execve']) {
  Object.defineProperty(process, name, { value: undefined, configurable: false });
}
// Some of Node reads it, whatever is in it.
Object.defineProperty(process, 'env', { value: Object.freeze({}), configurable: false });
for (const name of ['process', 'global', 'fetch', 'WebSocket', 'EventSource', 'navigator', 'Buffer', 'WebAssembly', 'Function', 'eval']) {
  Object.defineProperty(globalThis, name, { value: undefined, configurable: false });
}

// A refused `import()` rejects with an error of this side: what it leads to cannot be changed.
Object.defineProperty(Error, 'prepareStackTrace', { value: undefined, writable: false, configurable: false });
for (const name of ['Object', 'Array', 'Promise', 'String', 'Map', 'Set', 'JSON', 'Reflect', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'EvalError', 'ReferenceError']) {
  const value = (globalThis as unknown as Record<string, { prototype?: object }>)[name]!;
  Object.freeze(value);
  if (value.prototype) Object.freeze(value.prototype);
}
Object.freeze(Object.getPrototypeOf(() => {}));

let inside: Inside | undefined;

function begin({ source, line, maxPending }: { source: string; line: number; maxPending: number }): void {
  const context = createContext(constants.DONT_CONTEXTIFY, { codeGeneration: { strings: false, wasm: false } });
  const prepare = new Script(`(${prelude.toString()})`, { filename: 'prelude' }).runInContext(context) as typeof prelude;
  inside = prepare(write, maxPending);
  onUnhandled((reason) => inside!.fail(reason));
  try {
    // One line before the first of the script, which keeps its own numbers.
    const main: unknown = new Script(`(async () => { "use strict";\n${source}\n})`, { filename: 'script', lineOffset: line - 2 }).runInContext(context);
    inside.start(main);
  } catch (error) {
    inside.fail(error);
  }
}

function receive(text: string): void {
  if (text === 'ping') write('"pong"');
  else if (inside) inside.receive(text);
  else begin(JSON.parse(text) as Parameters<typeof begin>[0]);
}

let received = '';
stdin.setEncoding('utf8');
stdin.on('data', (chunk: string) => {
  received += chunk;
  for (let end = received.indexOf('\n'); end !== -1; end = received.indexOf('\n')) {
    const text = received.slice(0, end);
    received = received.slice(end + 1);
    receive(text);
  }
});
// The server is gone.
stdin.on('end', () => leave(0));
stdin.on('error', () => leave(0));
write('"ready"');
