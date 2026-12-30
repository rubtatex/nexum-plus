import type { Flow, FormField } from '@nexumplus/core/api-types';
import { computed, ref } from 'vue';
import { ApiError, type ApiClient } from '../api/client.ts';

export type FieldValue = string | boolean | null;
export type FormStep = Extract<Flow, { type: 'form' }>;
export type FormError = FormStep['errors'][number];

/** Text boxes hold text, numbers included, until the form is sent. */
function initialValue(field: FormField, translate: (text: string) => string): FieldValue {
  switch (field.type) {
    case 'boolean':
      return field.default ?? false;
    case 'choice':
      return field.default ?? null;
    case 'number':
      return field.default === undefined ? '' : String(field.default);
    case 'text':
      return translate(field.default ?? '');
    case 'password':
      return '';
  }
}

function toSend(field: FormField, value: FieldValue): string | number | boolean | undefined {
  if (value === null || value === '') return undefined;
  return field.type === 'number' ? Number(value) : value;
}

/**
 * One configuration of an integration, step by step. Its methods reject with an `ApiError`. `translate`
 * says a text it proposes, such as a name, in the language of the user.
 */
export function useConfigFlow(api: Pick<ApiClient, 'flows'>, translate = (text: string): string => text) {
  const flow = ref<Flow>();
  const values = ref<Record<string, FieldValue>>({});
  /** Changes when the flow is left, so that late answers are ignored. */
  let attempt = 0;

  const form = computed(() => (flow.value?.type === 'form' ? flow.value : undefined));
  const errorsByField = computed(() => {
    const errors = new Map<string, FormError>();
    for (const error of form.value?.errors ?? []) if (hasField(error.field)) errors.set(error.field, error);
    return errors;
  });
  /** Those that concern the whole form, or a field it does not have. */
  const formErrors = computed(() => (form.value?.errors ?? []).filter(({ field }) => !hasField(field)));

  function hasField(key: string | undefined): key is string {
    return key !== undefined && (form.value?.fields.some((field) => field.key === key) ?? false);
  }

  function show(next: Flow): void {
    const previous = form.value;
    flow.value = next;
    if (next.type !== 'form') return;
    // The same step again because something was wrong: what was filled in stays.
    const isCorrection = previous?.step === next.step && next.errors.length > 0;
    values.value = Object.fromEntries(
      next.fields.map((field) => {
        const kept = isCorrection ? values.value[field.key] : undefined;
        return [field.key, kept ?? initialValue(field, translate)];
      }),
    );
  }

  async function start(integration: string, discovered?: string): Promise<void> {
    cancel();
    const number = attempt;
    const next = await api.flows.start({ integration, ...(discovered !== undefined && { discovered }) });
    if (number === attempt) show(next);
    else if (next.type === 'form') discard(next.id);
  }

  async function submit(): Promise<void> {
    const current = form.value;
    if (!current) return;
    const number = attempt;
    const filled = current.fields.flatMap((field) => {
      const value = toSend(field, values.value[field.key] ?? null);
      return value === undefined ? [] : [[field.key, value] as const];
    });
    try {
      const next = await api.flows.submit(current.id, { step: current.step, values: Object.fromEntries(filled) });
      if (number === attempt) show(next);
    } catch (error) {
      // Left while the step was running: the server says so to a form nobody sees any more.
      if (number !== attempt) return;
      if (error instanceof ApiError && error.code === 'wrong_step') show(await api.flows.read(current.id));
      else throw error;
    }
  }

  /** Leaves the flow, which the server forgets if it was not over. */
  function cancel(): void {
    attempt += 1;
    const current = form.value;
    flow.value = undefined;
    values.value = {};
    if (current) discard(current.id);
  }

  function discard(id: string): void {
    // It may have expired, and does so by itself anyway.
    api.flows.cancel(id).catch((error: unknown) => {
      if (!(error instanceof ApiError)) throw error;
    });
  }

  return { flow, form, values, errorsByField, formErrors, start, submit, cancel };
}
