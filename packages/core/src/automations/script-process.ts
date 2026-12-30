import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { setPriority } from 'node:os';
import { fileURLToPath } from 'node:url';
import { ApiError } from '../api/errors.ts';
import { AUTOMATION_LIMITS } from '../api/limits.ts';

/** A Raspberry Pi that does something else takes a while. */
const START_TIMEOUT_MS = 20_000;
const PING_INTERVAL_MS = 2_000;
/** In a row, without an answer: it loops without ever waiting. Counted, as this process may be the one that was late. */
const MAX_MISSED_PINGS = 3;
/** One message: a pattern with every point it can have. */
const MAX_MESSAGE_LENGTH = 256 * 1024;

export interface ScriptFailure {
  code: string;
  message: string;
  /** In the text of the automation. */
  line: number | null;
}

export interface ScriptProcessOptions {
  source: string;
  /** Of the text of the automation, where the script starts. */
  line: number;
  /** What it asks for. A rejection is thrown at the script. Nothing of it was checked. */
  onCall: (op: unknown, args: unknown, drawn: unknown) => Promise<unknown>;
  /** Called once, unless it is killed. */
  onEnd: (failure?: ScriptFailure) => void;
}

let childCode: string | undefined;

/**
 * The text of the process, handed over on its command line: it has no right to read a file, its own included.
 * Without a JIT compiler there is no WebAssembly either, which Node needs to strip types: done here.
 */
function readChildCode(): string {
  if (childCode === undefined) {
    const isTypeScript = import.meta.url.endsWith('.ts');
    const text = readFileSync(fileURLToPath(new URL(`./script-child.${isTypeScript ? 'ts' : 'js'}`, import.meta.url)), 'utf8');
    childCode = isTypeScript ? stripTypeScriptTypes(text) : text;
  }
  return childCode;
}

/** One script, in a process of its own that only holds two streams with this one. See `script-child.ts`. */
export class ScriptProcess {
  readonly #options: ScriptProcessOptions;
  readonly #child: ChildProcess;
  #received = '';
  #errors = '';
  #calls = 0;
  #isReady = false;
  #isOver = false;
  #timer: NodeJS.Timeout;
  #missedPings = 0;

  constructor(options: ScriptProcessOptions) {
    this.#options = options;
    const flags = [
      '--permission',
      '--jitless',
      '--disallow-code-generation-from-strings',
      '--no-warnings',
      `--max-old-space-size=${AUTOMATION_LIMITS.scriptMemoryMb}`,
      '--max-semi-space-size=1',
      '--input-type=module',
    ];
    const child = spawn(process.execPath, [...flags, '--eval', readChildCode()], { env: {}, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.#child = child;
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => this.#receive(chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      this.#errors = (this.#errors + chunk).slice(-4_096);
    });
    // Writing to one that has just died: its end is what tells.
    child.stdin.on('error', () => {});
    child.on('error', (error) => this.#fail('script_not_started', `The script could not be started: ${error.message}`));
    child.on('close', (code, signal) => this.#noteExit(code, signal));
    try {
      // Devices and the general stop come first.
      if (child.pid !== undefined) setPriority(child.pid, 10);
    } catch {
      // It runs all the same.
    }
    this.#timer = setTimeout(() => this.#fail('script_not_started', 'The script took too long to start'), START_TIMEOUT_MS);
  }

  /** Whatever it is doing, and without waiting. Nothing is heard of it afterwards. */
  kill(): void {
    this.#isOver = true;
    clearTimeout(this.#timer);
    this.#child.kill('SIGKILL');
  }

  #receive(chunk: string): void {
    if (this.#isOver) return;
    this.#received += chunk;
    for (let end = this.#received.indexOf('\n'); end !== -1 && !this.#isOver; end = this.#received.indexOf('\n')) {
      const text = this.#received.slice(0, end);
      this.#received = this.#received.slice(end + 1);
      this.#take(text);
    }
    if (this.#received.length > MAX_MESSAGE_LENGTH) this.#fail('script_failed', 'The script sent something far too long');
  }

  #take(text: string): void {
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      this.#fail('script_failed', 'The script broke the way it talks to the server');
      return;
    }
    this.#missedPings = 0;
    if (message === 'ready' && !this.#isReady) this.#begin();
    else if (typeof message === 'object' && message !== null) this.#takeMessage(message as Record<string, unknown>);
  }

  #takeMessage({ type, id, op, args, drawn, message, code, line }: Record<string, unknown>): void {
    if (type === 'done') this.#end();
    else if (type === 'failed') {
      const text = typeof message === 'string' ? message.slice(0, 500) : 'The script failed';
      const place = typeof line === 'number' && Number.isSafeInteger(line) && line > 0 ? line : null;
      this.#end({ code: typeof code === 'string' ? code.slice(0, 64) : 'script_failed', message: text, line: place });
    } else if (type === 'call' && typeof id === 'number') {
      this.#calls += 1;
      if (this.#calls > AUTOMATION_LIMITS.scriptCalls) this.#fail('too_many_calls', 'The script asks for too much at once');
      else void this.#answer(id, op, args, drawn);
    }
  }

  async #answer(id: number, op: unknown, args: unknown, drawn: unknown): Promise<void> {
    let answer: object;
    try {
      answer = { id, ok: true, value: (await this.#options.onCall(op, args, drawn)) ?? null };
    } catch (error) {
      const { code, message } = error instanceof ApiError ? error : new ApiError(500, 'internal_error', 'Internal error');
      answer = { id, ok: false, error: { code, message } };
    }
    this.#calls -= 1;
    if (!this.#isOver) this.#send(JSON.stringify(answer));
  }

  #begin(): void {
    this.#isReady = true;
    const { source, line } = this.#options;
    this.#send(JSON.stringify({ source, line, maxPending: AUTOMATION_LIMITS.scriptCalls }));
    clearTimeout(this.#timer);
    this.#watch();
  }

  /** No time limit: only a script that no longer listens is ended. */
  #watch(): void {
    this.#send('ping');
    this.#timer = setTimeout(() => {
      this.#missedPings += 1;
      if (this.#missedPings > MAX_MISSED_PINGS) this.#fail('script_unresponsive', 'The script loops without ever waiting');
      else this.#watch();
    }, PING_INTERVAL_MS);
  }

  #send(text: string): void {
    this.#child.stdin?.write(`${text}\n`);
  }

  #noteExit(code: number | null, signal: string | null): void {
    if (this.#isOver) return;
    if (/heap out of memory|allocation failed/i.test(this.#errors)) {
      this.#fail('script_out_of_memory', `The script used more than ${AUTOMATION_LIMITS.scriptMemoryMb} MB of memory`);
    } else this.#fail('script_failed', `The script ended without a word (${signal ?? code ?? 'unknown'})`);
  }

  #fail(code: string, message: string): void {
    this.#end({ code, message, line: null });
  }

  #end(failure?: ScriptFailure): void {
    if (this.#isOver) return;
    this.kill();
    this.#options.onEnd(failure);
  }
}
