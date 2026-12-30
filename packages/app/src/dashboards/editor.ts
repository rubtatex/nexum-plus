import type { Dashboard } from '@nexumplus/core/api-types';
import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue';
import { ApiError } from '../api/client.ts';
import { useDashboardsStore } from '../stores/dashboards.ts';
import { useSessionStore } from '../stores/session.ts';
import { isSameDraft, isSameLayout, placeOf, toDraft, toRequest, updateMissing, type ErrorPlace, type KeyedSection } from './layout.ts';

export type LayoutEditor = ReturnType<typeof useLayoutEditor>;

/** What someone does to the layout of one dashboard, from "Edit" to "Save" or "Cancel". */
export function useLayoutEditor() {
  const session = useSessionStore();
  const dashboards = useDashboardsStore();

  /** The dashboard as it was when the editing began, or as it was last found to be the same. */
  const base = shallowRef<Dashboard>();
  const initial = shallowRef<KeyedSection[]>([]);
  const draft = shallowRef<KeyedSection[]>([]);
  /** Someone else changed the layout meanwhile: this is theirs. */
  const theirs = shallowRef<Dashboard>();
  const error = shallowRef<ApiError>();
  /** Where the error belongs, when it is about a part of the draft. */
  const place = shallowRef<ErrorPlace>();
  const busy = ref(false);

  const isActive = computed(() => base.value !== undefined);
  const id = computed(() => base.value?.id);
  const isChanged = computed(() => isActive.value && !isSameDraft(draft.value, initial.value));
  const isGone = computed(
    () => base.value !== undefined && dashboards.list !== undefined && dashboards.infoOf(base.value.id) === undefined,
  );

  function forget(): void {
    theirs.value = error.value = place.value = undefined;
  }

  function start(dashboard: Dashboard): void {
    forget();
    base.value = dashboard;
    draft.value = initial.value = toDraft(dashboard.sections);
    dashboards.held = dashboard.id;
  }

  function end(): void {
    forget();
    base.value = undefined;
    draft.value = initial.value = [];
    dashboards.held = undefined;
  }

  function change(next: KeyedSection[]): void {
    if (busy.value || !isActive.value) return;
    draft.value = next;
    error.value = place.value = undefined;
  }

  /** Compares with the layout as it is now. What went missing or came back is no change of the layout. */
  async function compare(): Promise<void> {
    const before = base.value;
    if (!before) return;
    const now = await dashboards.load(before.id);
    if (base.value !== before || now.revision === before.revision) return;
    if (!isChanged.value) start(now);
    else if (now.automatic === before.automatic && isSameLayout(now.sections, before.sections)) {
      base.value = now;
      draft.value = updateMissing(draft.value, now.sections);
      initial.value = updateMissing(initial.value, now.sections);
      theirs.value = undefined;
    } else theirs.value = now;
  }

  watch(
    () => base.value && dashboards.infoOf(base.value.id)?.revision,
    (revision) => {
      if (busy.value || revision === undefined || revision === base.value?.revision) return;
      void compare().catch((caught: unknown) => {
        // The connection is lost, or the dashboard is: saving will tell.
        if (!(caught instanceof ApiError)) throw caught;
      });
    },
  );
  watch(
    () => dashboards.mayEdit,
    (mayEdit) => mayEdit || end(),
  );
  onScopeDispose(end);

  async function send(): Promise<void> {
    const { id: dashboard, revision } = base.value!;
    dashboards.accept(
      await session.api.dashboards.setLayout(dashboard, { revision, sections: toRequest(draft.value) }),
    );
  }

  /** Ends the editing unless it fails. Without a change, nothing is sent: an automatic dashboard stays so. */
  async function save(): Promise<void> {
    if (busy.value || !isActive.value || theirs.value) return;
    if (!isChanged.value) return end();
    busy.value = true;
    error.value = place.value = undefined;
    try {
      try {
        await send();
      } catch (caught) {
        if (!(caught instanceof ApiError) || caught.code !== 'layout_changed') throw caught;
        await compare();
        // Told by `theirs`, with what can be done.
        if (theirs.value) return;
        await send();
      }
      end();
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught;
      error.value = caught;
      place.value = placeOf(caught.path, draft.value);
    } finally {
      busy.value = false;
    }
  }

  /** Goes on with this draft, which will replace what the other did. */
  function keepMine(): void {
    if (!theirs.value) return;
    base.value = theirs.value;
    draft.value = updateMissing(draft.value, theirs.value.sections);
    initial.value = toDraft(theirs.value.sections);
    theirs.value = undefined;
  }
  function takeTheirs(): void {
    if (theirs.value) start(theirs.value);
  }

  return reactive({
    draft,
    theirs,
    error,
    place,
    busy,
    isActive,
    id,
    isChanged,
    isGone,
    start,
    end,
    change,
    save,
    keepMine,
    takeTheirs,
  });
}
