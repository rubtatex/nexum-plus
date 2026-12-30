import type { FormError, FormField, FormValues } from '@nexumplus/sdk';

/** Checks what a client filled in. Returns what the integration may receive, or what is wrong. */
export function checkForm(
  fields: readonly FormField[],
  input: Readonly<Record<string, unknown>>,
): { values: FormValues } | { errors: FormError[] } {
  const values: FormValues = {};
  const errors: FormError[] = [];
  for (const name of Object.keys(input)) {
    if (!fields.some((field) => field.key === name)) {
      errors.push({ field: name, code: 'unknown_field', message: 'This form has no such field' });
    }
  }
  for (const field of fields) {
    const value = Object.hasOwn(input, field.key) ? input[field.key] : undefined;
    // An empty text box and an absent value are the same thing to whoever fills the form.
    if (value === undefined || value === null || (value === '' && field.type !== 'boolean')) {
      if (field.required !== false) errors.push({ field: field.key, code: 'required', message: 'Required' });
      continue;
    }
    const error = checkField(field, value);
    if (error) errors.push({ field: field.key, ...error });
    else values[field.key] = value as string | number | boolean;
  }
  return errors.length > 0 ? { errors } : { values };
}

function checkField(field: FormField, value: unknown): Omit<FormError, 'field'> | undefined {
  switch (field.type) {
    case 'text':
    case 'password': {
      if (typeof value !== 'string') return { code: 'invalid_type', message: 'Must be text' };
      const { maxLength = 1024 } = field;
      if (value.length > maxLength) return { code: 'too_long', message: `At most ${maxLength} characters` };
      if (field.type === 'password') return undefined;
      const { minLength = 0, pattern } = field;
      if (value.length < minLength) return { code: 'too_short', message: `At least ${minLength} characters` };
      if (pattern !== undefined && !new RegExp(pattern, 'u').test(value)) {
        return { code: 'invalid_format', message: 'Not in the expected format' };
      }
      return undefined;
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { code: 'invalid_type', message: 'Must be a number' };
      }
      const { min = -Infinity, max = Infinity, step } = field;
      if (value < min || value > max) return { code: 'out_of_range', message: `From ${min} to ${max}` };
      const steps = step === undefined ? 0 : (value - (field.min ?? 0)) / step;
      if (Math.abs(steps - Math.round(steps)) > 1e-9) {
        return { code: 'invalid_step', message: `In steps of ${step}` };
      }
      return undefined;
    }
    case 'boolean':
      return typeof value === 'boolean' ? undefined : { code: 'invalid_type', message: 'Must be true or false' };
    case 'choice':
      return field.options.some((option) => option.value === value)
        ? undefined
        : { code: 'invalid_option', message: 'Not one of the options' };
  }
}
