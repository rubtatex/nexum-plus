/** Whether a value is the error of that name, with a code, from any copy of the SDK. */
export function isErrorNamed(name: string, value: unknown): boolean {
  return value instanceof Error && value.name === name && typeof (value as { code?: unknown }).code === 'string';
}
