import { parentPort, workerData } from 'node:worker_threads';
import { HistoryFile, problemOf } from './history-file.ts';
import type { Batch, Erased, Erasure, FileStatus, HistoryProblem, LineFilter, LogLine, Opened, PointsAnswer, PointsQuery, SeriesRange } from './model.ts';

/** What the server asks of this thread, one message each way. */
export interface FileOperations {
  open: (given: Record<string, never>) => Opened;
  write: (batch: Batch) => void;
  readLines: (filter: LineFilter) => LogLine[];
  listSeries: (given: { device?: string | undefined }) => SeriesRange[];
  readPoints: (query: PointsQuery) => PointsAnswer;
  status: (given: Record<string, never>) => FileStatus;
  tidy: (given: { now: number; keepMs: number; isWhole: boolean }) => void;
  erase: (erasure: Erasure) => Erased;
  forgetDevice: (given: { device: string }) => void;
  close: (given: Record<string, never>) => void;
}
export type FileOperation = keyof FileOperations;

export interface FileRequest {
  id: number;
  operation: FileOperation;
  given: never;
}

export type FileReply =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; problem: HistoryProblem; message: string };

export interface WorkerData {
  path: string;
  maxBytes: number;
}

const { path, maxBytes } = workerData as WorkerData;
const file = new HistoryFile(path, { maxBytes });

const operations: { [name in FileOperation]: (given: Parameters<FileOperations[name]>[0]) => ReturnType<FileOperations[name]> | Promise<ReturnType<FileOperations[name]>> } = {
  open: () => file.open(),
  write: (batch) => file.write(batch),
  readLines: (filter) => file.readLines(filter),
  listSeries: ({ device }) => file.listSeries(device),
  readPoints: (query) => file.readPoints(query),
  status: () => file.status(),
  tidy: (given) => inTurn(() => file.tidy(given)),
  erase: (erasure) => inTurn(() => file.erase(erasure)),
  forgetDevice: ({ device }) =>
    inTurn(function* () {
      yield* file.forgetDevice(device);
    }),
  close: () => file.close(),
};

let last: Promise<unknown> = Promise.resolve();

/** One long work at a time. Whatever else is asked is done between two of its steps. */
function inTurn<T>(start: () => Generator<void, T>): Promise<T> {
  const work = async () => {
    const steps = start();
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const turn = last.then(work, work);
  last = turn.catch(() => {});
  return turn;
}

async function answer({ id, operation, given }: FileRequest): Promise<void> {
  let reply: FileReply;
  try {
    reply = { id, ok: true, result: await operations[operation](given) };
  } catch (error) {
    reply = { id, ok: false, problem: problemOf(error), message: error instanceof Error ? error.message : String(error) };
  }
  parentPort!.postMessage(reply);
}

parentPort!.on('message', (request: FileRequest) => void answer(request));
