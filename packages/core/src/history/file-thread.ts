import { Worker } from 'node:worker_threads';
import { HistoryError, SECOND } from './model.ts';
import type { FileOperation, FileOperations, FileReply, FileRequest, WorkerData } from './history-worker.ts';

/** An SD card may be busy for seconds. Beyond that, whoever waits is told so. */
const ANSWER_TIMEOUT_MS = 15 * SECOND;
/** Removing months of data takes a while. */
const LONG_TIMEOUT_MS = 120 * SECOND;
const LONG: ReadonlySet<FileOperation> = new Set(['tidy', 'erase', 'forgetDevice']);

interface Waiting {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * The file, from the side of the server: a disk that is slow, full or broken keeps nobody waiting but those who ask for
 * what is in the file. The thread is started with the first question, and again if it ended.
 */
export class FileThread {
  readonly #data: WorkerData;
  readonly #onEnd: (error: Error | undefined) => void;
  readonly #waiting = new Map<number, Waiting>();
  #worker: Worker | undefined;
  #count = 0;

  /** `onEnd` is called when the thread ended by itself. */
  constructor(data: WorkerData, onEnd: (error: Error | undefined) => void) {
    this.#data = data;
    this.#onEnd = onEnd;
  }

  ask<Name extends FileOperation>(
    operation: Name,
    given: Parameters<FileOperations[Name]>[0],
    timeoutMs = LONG.has(operation) ? LONG_TIMEOUT_MS : ANSWER_TIMEOUT_MS,
  ): Promise<ReturnType<FileOperations[Name]>> {
    return new Promise((resolve, reject) => {
      const id = (this.#count += 1);
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        reject(new HistoryError('unavailable', 'The disk did not answer in time'));
      }, timeoutMs).unref();
      this.#waiting.set(id, { resolve: resolve as Waiting['resolve'], reject, timer });
      this.#start().postMessage({ id, operation, given: given as never } satisfies FileRequest);
    });
  }

  /** Whatever was asked before is done first, unless that takes longer. */
  async end(timeoutMs: number): Promise<void> {
    const worker = this.#worker;
    if (!worker) return;
    // Otherwise the process would not wait for it.
    worker.ref();
    await this.ask('close', {}, timeoutMs).catch(() => {});
    this.#worker = undefined;
    await worker.terminate();
    this.#fail();
  }

  #start(): Worker {
    if (this.#worker) return this.#worker;
    const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
    const worker = new Worker(new URL(`./history-worker.${extension}`, import.meta.url), {
      workerData: this.#data,
      name: 'history',
      resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 2 },
    });
    this.#worker = worker;
    // It must not keep alive a server that stops.
    worker.unref();
    worker.on('message', (reply: FileReply) => {
      const waiting = this.#waiting.get(reply.id);
      if (!waiting) return;
      this.#waiting.delete(reply.id);
      clearTimeout(waiting.timer);
      if (reply.ok) waiting.resolve(reply.result);
      else waiting.reject(new HistoryError(reply.problem, reply.message));
    });
    let failure: Error | undefined;
    // Followed by `exit`.
    worker.on('error', (error) => {
      failure = error instanceof Error ? error : new Error(String(error));
    });
    worker.on('exit', () => {
      if (this.#worker !== worker) return;
      this.#worker = undefined;
      this.#fail();
      this.#onEnd(failure);
    });
    return worker;
  }

  #fail(): void {
    for (const { reject, timer } of this.#waiting.values()) {
      clearTimeout(timer);
      reject(new HistoryError('unavailable', 'The thread of the history ended'));
    }
    this.#waiting.clear();
  }
}
