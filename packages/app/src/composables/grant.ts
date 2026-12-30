import { computed, ref, shallowRef, watch, type Ref } from 'vue';
import { grantFieldOf, toGrantChanges, toGrantForm, type Grant, type GrantForm } from '../access/grant.ts';
import { useDevicesStore } from '../stores/devices.ts';
import { useSessionStore } from '../stores/session.ts';
import type { useAction } from './action.ts';

/** The section "Access" of a dialog, whose request is run by `action`. */
export function useGrant({ error, code }: Pick<ReturnType<typeof useAction>, 'error' | 'code'>) {
  const session = useSessionStore();
  const devices = useDevicesStore();

  /** What someone creates starts with what they hold, as the server does for what is not said. */
  const own = (): Grant => ({ restrictions: session.restrictions, expiresAt: session.expiresAt });
  const before = shallowRef(own());
  const form = ref(toGrantForm(before.value)) as Ref<GrantForm>;

  function start(grant: Grant = own()): void {
    before.value = grant;
    form.value = toGrantForm(grant);
  }

  // Whatever is corrected may be sent again.
  watch(form, () => (error.value = undefined), { deep: true });

  const changes = () => toGrantChanges(form.value, before.value);
  /** The part of the section that the last error is about. */
  const field = computed(() =>
    error.value === undefined
      ? undefined
      : grantFieldOf(code.value, changes(), (id) => devices.summaries?.has(id) !== false),
  );

  return { form, start, changes, field };
}
