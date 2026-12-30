import type { TopicState, UpdateState } from '@nexumplus/core/api-types';
import { readDownload, type Download } from '../integrations/catalog.ts';

type Checks = UpdateState['checks'];

/** What changes by itself: read from the topic `system/update`, or from an answer until it speaks. */
export interface UpdateStatus {
  version: string;
  installation: UpdateState['installation'];
  automatic: boolean;
  checking: boolean;
  checkedAt: string | null;
  checkError: string | null;
  rateLimitedUntil: string | null;
  /** The latest version, when it is later than the one running. */
  available: string | null;
  step: UpdateState['step'];
  target: string | null;
  download: Download | undefined;
  settling: boolean;
}

export function readStatus(state: TopicState | undefined): UpdateStatus | undefined {
  if (!state) return undefined;
  return {
    version: String(state.version),
    installation: state.installation as UpdateStatus['installation'],
    automatic: state.automaticCheck === true,
    checking: state.checking === true,
    checkedAt: textOf(state.checkedAt),
    checkError: textOf(state.checkError),
    rateLimitedUntil: textOf(state.rateLimitedUntil),
    available: textOf(state.available),
    step: (state.step ?? null) as UpdateStatus['step'],
    target: textOf(state.target),
    download: readDownload(state),
    settling: state.settling === true,
  };
}

export function statusOf(answer: UpdateState): UpdateStatus {
  const { version, installation, available, step, target, download, settling } = answer;
  const { automatic, running: checking, checkedAt, error: checkError, rateLimitedUntil }: Checks = answer.checks;
  const topic = { 'download.received': download?.received ?? null, 'download.total': download?.total ?? null };
  return {
    version,
    installation,
    automatic,
    checking,
    checkedAt,
    checkError,
    rateLimitedUntil,
    available: available?.version ?? null,
    step,
    target,
    download: readDownload(topic),
    settling,
  };
}

/** What the topic only names, and an answer describes. */
const DESCRIBED = ['version', 'installation', 'checkedAt', 'available', 'next', 'obstacle', 'previous', 'settling', 'outcome.at', 'outcome.read'];

/** Changes when an answer is to be asked again. Undefined until the topic has values. */
export function answerMark(state: TopicState | undefined): string | undefined {
  return state && DESCRIBED.map((key) => String(state[key])).join('\n');
}

const textOf = (value: unknown): string | null => (typeof value === 'string' ? value : null);
