/** Durations as automations write them: `1h30m`, `1.5s`, `500ms`. The server is the one that refuses a wrong one. */
const PARTS = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?(?:(\d+)ms)?$/;

export const UNITS = { ms: 1, s: 1_000, min: 60_000, h: 3_600_000 } as const;
export type Unit = keyof typeof UNITS;

/** In milliseconds. Undefined when it is not one. */
export function parseDuration(text: unknown): number | undefined {
  const parts = typeof text === 'string' && text !== '' ? PARTS.exec(text) : null;
  if (!parts) return undefined;
  const [hours = 0, minutes = 0, seconds = 0, milliseconds = 0] = parts.slice(1).map((part) => Number(part ?? 0));
  return Math.round(hours * UNITS.h + minutes * UNITS.min + seconds * UNITS.s + milliseconds);
}

export function writeDuration(ms: number): string {
  const whole = Math.max(0, Math.round(ms));
  if (whole < UNITS.s) return whole === 0 ? '0s' : `${whole}ms`;
  const hours = Math.floor(whole / UNITS.h);
  const minutes = Math.floor((whole % UNITS.h) / UNITS.min);
  const seconds = (whole % UNITS.min) / UNITS.s;
  return `${hours > 0 ? `${hours}h` : ''}${minutes > 0 ? `${minutes}m` : ''}${seconds > 0 ? `${seconds}s` : ''}`;
}

/** The unit in which it is a round number: 90 s stays in seconds, 2 min does not. */
export function unitOf(ms: number): Unit {
  if (ms === 0) return 's';
  if (ms < UNITS.s) return 'ms';
  return (['h', 'min'] as const).find((unit) => ms % UNITS[unit] === 0) ?? 's';
}

/** As a clock shows it: `0:09`, `12:30`, `1:05:00`. */
export function toClock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  const two = (value: number) => String(value).padStart(2, '0');
  const [h, m, s] = [Math.floor(seconds / 3_600), Math.floor(seconds / 60) % 60, seconds % 60];
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}
