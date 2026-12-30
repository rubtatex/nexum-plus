import type { LogLine, LogPage } from '@nexumplus/core/api-types';
import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue';
import { ApiError, type LogRequest } from '../api/client.ts';
import { serverClock } from '../api/server-clock.ts';
import { isWanted, toRequest, type LogFilter } from '../history/filters.ts';
import { readLines } from '../history/lines.ts';
import { useLiveStore } from '../stores/live.ts';
import { useSessionStore } from '../stores/session.ts';

export const LOG_TOPIC = 'log';
const PAGE = 50;
/** An open page gathers no more than that by itself: the oldest leave, and can be read again. */
const MOST_LINES = 1_000;
const LINES_LEFT = 500;
/** A line grows for a minute at most. */
const GROWTH_MS = 65_000;
const MOST_AT_ONCE = 200;

/** Whether the log is recorded, from its topic. Undefined until it has said so. */
export function useRecording() {
  const live = useLiveStore();
  const state = computed(() => live.topics.get(LOG_TOPIC));
  return {
    isOff: computed(() => state.value?.recording === false),
    problem: computed(() => (typeof state.value?.problem === 'string' ? state.value.problem : undefined)),
    revision: computed(() => state.value?.revision),
  };
}

/**
 * The log, from the latest line, for as long as the calling component lives: pages of the API, and the last lines as
 * the topic tells them, put together by id.
 */
export function useLogFeed(filter: () => LogFilter) {
  const { api } = useSessionStore();
  const live = useLiveStore();
  onScopeDispose(live.subscribe(LOG_TOPIC));
  const { revision, problem } = useRecording();

  /** From the latest. A line that did not change stays the same object. */
  const lines = shallowRef<readonly LogLine[]>([]);
  const next = ref<number | null>(null);
  const error = shallowRef<ApiError>();
  const isLoading = ref(false);
  const isLoadingMore = ref(false);
  /** Once something was read. */
  const isReady = ref(false);

  /** The latest line there was when the reader left the top. Later ones wait. */
  const heldFrom = ref<number>();

  /** What the lines on screen were asked with. */
  let asked: LogRequest | undefined;
  let recent: ReadonlyMap<number, LogLine> = new Map();

  function show(found: Map<number, LogLine>): void {
    const sorted = [...found.values()].sort((a, b) => b.id - a.id);
    const isUnchanged = sorted.length === lines.value.length && sorted.every((line, index) => line === lines.value[index]);
    if (!isUnchanged) lines.value = sorted;
  }

  /** Puts what the topic says over what was read. */
  function merge(): void {
    if (!asked) return;
    const found = new Map(lines.value.map((line) => [line.id, line]));
    for (const [id, line] of recent) {
      if (isWanted(line, asked)) found.set(id, line);
      else found.delete(id);
    }
    show(found);
    if (heldFrom.value === undefined && lines.value.length > MOST_LINES) {
      lines.value = lines.value.slice(0, LINES_LEFT);
      next.value = lines.value.at(-1)!.id;
    }
  }

  // --- Reading

  let requests = 0;
  /** `isSame`: what was read before is still true, so that whoever reads far down stays there. */
  async function load(isSame = false): Promise<void> {
    const request = (requests += 1);
    const wanted = toRequest(filter(), serverClock.now());
    isLoading.value = true;
    isLoadingMore.value = false;
    try {
      const page = await api.log.read({ ...wanted, limit: PAGE });
      if (request !== requests) return;
      error.value = undefined;
      asked = wanted;
      accept(page, isSame);
      isReady.value = true;
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught;
      if (request !== requests) return;
      error.value = caught;
      if (isSame) return;
      // They are not what was asked for.
      asked = undefined;
      lines.value = [];
      next.value = null;
    } finally {
      if (request === requests) isLoading.value = false;
    }
  }

  function accept(page: LogPage, isSame: boolean): void {
    const oldest = page.lines.at(-1)?.id;
    const isJoined = isSame && page.next !== null && oldest !== undefined && (lines.value[0]?.id ?? 0) >= oldest;
    const older = isJoined ? lines.value.filter(({ id }) => id < oldest) : [];
    if (older.length === 0) next.value = page.next;
    if (!isSame) heldFrom.value = undefined;
    lines.value = [...page.lines, ...older];
    merge();
  }

  async function loadMore(): Promise<void> {
    if (next.value === null || !asked || isLoading.value || isLoadingMore.value) return;
    const request = requests;
    isLoadingMore.value = true;
    try {
      const page = await api.log.read({ ...asked, limit: PAGE, before: next.value });
      if (request !== requests) return;
      error.value = undefined;
      next.value = page.next;
      show(new Map([...page.lines, ...lines.value].map((line) => [line.id, line])));
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught;
      if (request === requests) error.value = caught;
    } finally {
      if (request === requests) isLoadingMore.value = false;
    }
  }

  // --- Following

  /** Those that left the topic while they could still change. */
  const unfinished = new Set<number>();
  let finishing: ReturnType<typeof setTimeout> | undefined;
  onScopeDispose(() => clearTimeout(finishing));

  async function finish(): Promise<void> {
    finishing = undefined;
    const ids = [...unfinished];
    unfinished.clear();
    const [first, last] = [Math.min(...ids), Math.max(...ids)];
    try {
      const page = await api.log.read({ before: last + 1, limit: Math.min(MOST_AT_ONCE, last - first + 1) });
      const found = new Map(lines.value.map((line) => [line.id, line]));
      for (const line of page.lines) if (ids.includes(line.id) && found.has(line.id)) found.set(line.id, line);
      show(found);
    } catch (caught) {
      // The next reading will tell.
      if (!(caught instanceof ApiError)) throw caught;
    }
  }

  watch(
    () => readLines(live.topics.get(LOG_TOPIC), recent),
    (now) => {
      const before = recent;
      recent = now;
      for (const [id, line] of before) if (line.growing && !now.has(id)) unfinished.add(id);
      if (unfinished.size > 0) finishing ??= setTimeout(() => void finish(), GROWTH_MS);
      merge();
      // More came at once than the topic holds, or the server started again.
      const isBroken = before.size > 0 && now.size > 0 && Math.min(...now.keys()) > Math.max(...before.keys()) + 1;
      if (isBroken && isReady.value) void load(true);
    },
  );

  watch(
    () => live.connected,
    (connected) => {
      if (connected) void load(true);
    },
    { immediate: true },
  );
  watch(revision, (now, before) => {
    if (now !== undefined && before !== undefined) void load();
  });
  watch(problem, (now, before) => {
    if (before !== undefined && now === undefined) void load(true);
  });
  watch(
    () => JSON.stringify(filter()),
    () => void load(),
  );

  // --- What is on screen

  function setReading(isReading: boolean): void {
    if (!isReading) heldFrom.value = undefined;
    else heldFrom.value ??= lines.value[0]?.id;
  }
  const shown = computed(() => {
    const held = heldFrom.value;
    return held === undefined ? lines.value : lines.value.filter(({ id }) => id <= held);
  });
  const fresh = computed(() => lines.value.length - shown.value.length);

  return reactive({ lines: shown, all: lines, fresh, next, error, isLoading, isLoadingMore, isReady, load, loadMore, setReading });
}
