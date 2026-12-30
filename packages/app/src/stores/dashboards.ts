import type { CreateDashboardRequest, Dashboard } from '@nexumplus/core/api-types';
import { defineStore } from 'pinia';
import { computed, reactive, ref, shallowReactive, watch } from 'vue';
import { ApiError } from '../api/client.ts';
import { readDashboards, selectDashboard, type DashboardInfo } from '../dashboards/selection.ts';
import { useLiveStore } from './live.ts';
import { useSessionStore } from './session.ts';

const TOPIC = 'dashboards';

/** Which dashboards there are, from the topic `dashboards`, and what they hold, from the API. */
export const useDashboardsStore = defineStore('dashboards', () => {
  const session = useSessionStore();
  const live = useLiveStore();
  /** With their layouts, as last read. */
  const read = shallowReactive(new Map<string, Dashboard>());
  /** Made here, and not in the topic yet. */
  const created = reactive(new Set<string>());

  const state = computed(() => live.topics.get(TOPIC));
  /** Undefined until the server said which ones there are. */
  const list = computed<DashboardInfo[] | undefined>(() => state.value && readDashboards(state.value));
  const opens = computed(() => (typeof state.value?.opens === 'string' ? state.value.opens : null));
  watch(list, (known) => known?.forEach(({ id }) => created.delete(id)), { flush: 'sync' });

  const infoOf = (id: string): DashboardInfo | undefined =>
    list.value?.find((other) => other.id === id) ?? (created.has(id) ? read.get(id) : undefined);

  const mayEdit = computed(() => session.can('dashboards.edit') && session.can('devices.view'));

  // --- The one on screen, chosen by the page of dashboards and named by the title above it.

  const asked = ref<string>();
  const shown = ref<string>();
  /** The address leads to a dashboard that is not there, or no longer. */
  const isGone = ref(false);
  /** One that must stay on screen whatever happens to it. */
  const held = ref<string>();

  /** Called with what the address says: undefined for Home. */
  function show(id: string | undefined): void {
    if (asked.value === id) return;
    asked.value = id;
    shown.value = undefined;
  }

  watch(
    [asked, shown, list, opens, held, () => created.size],
    () => {
      if (!list.value || held.value !== undefined) return;
      const selection = selectDashboard({
        asked: asked.value,
        shown: shown.value,
        opens: opens.value,
        isVisible: (id) => infoOf(id) !== undefined,
      });
      shown.value = selection.id;
      isGone.value = selection.isGone;
    },
    { immediate: true, flush: 'sync' },
  );

  // Last, as it starts at once.
  watch(
    () => session.can('devices.view'),
    (allowed, _before, onCleanup) => {
      read.clear();
      created.clear();
      shown.value = held.value = undefined;
      if (allowed) onCleanup(live.subscribe(TOPIC));
    },
    { immediate: true, flush: 'sync' },
  );

  // --- Requests. Each rejects with an `ApiError`.

  let requests = 0;
  /** The last request whose answer was taken, by dashboard: answers may come in another order. */
  const answered = new Map<string, number>();

  /** The answer of a change, or of a reading that began at `request`. */
  function accept(dashboard: Dashboard, request = (requests += 1)): void {
    if (request < (answered.get(dashboard.id) ?? 0)) return;
    answered.set(dashboard.id, request);
    read.set(dashboard.id, dashboard);
  }

  async function load(id: string): Promise<Dashboard> {
    const request = (requests += 1);
    const dashboard = await session.api.dashboards.read(id);
    accept(dashboard, request);
    return dashboard;
  }

  async function create(body: CreateDashboardRequest): Promise<Dashboard> {
    const dashboard = await session.api.dashboards.create(body);
    accept(dashboard);
    // The topic may have been faster.
    if (!list.value?.some(({ id }) => id === dashboard.id)) created.add(dashboard.id);
    return dashboard;
  }

  return { list, opens, mayEdit, read, shown, isGone, held, infoOf, show, accept, load, create };
});

/** The layout of the dashboard that `id` gives, read again each time its revision changes. */
export function useLayout(id: () => string | undefined) {
  const live = useLiveStore();
  const dashboards = useDashboardsStore();
  const error = ref<ApiError>();
  const dashboard = computed(() => dashboards.read.get(id() ?? ''));

  let reading = 0;
  async function load(): Promise<void> {
    const wanted = id();
    if (wanted === undefined) return;
    const number = (reading += 1);
    try {
      await dashboards.load(wanted);
      if (number === reading) error.value = undefined;
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught;
      // No longer there: the topic says so.
      if (number === reading) error.value = caught.code === 'unknown_dashboard' ? undefined : caught;
    }
  }

  const revision = computed(() => dashboards.infoOf(id() ?? '')?.revision);
  watch(
    [id, revision, () => live.connected],
    ([wanted, now, connected], [before]) => {
      if (wanted !== before) error.value = undefined;
      if (connected && now !== undefined && now !== dashboard.value?.revision) void load();
    },
    { immediate: true },
  );

  return { dashboard, error, load };
}
