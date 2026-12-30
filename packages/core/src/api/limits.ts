/** Input limits, shared with the interface so that forms can explain them. */
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 256;
export const USERNAME_PATTERN = '^[A-Za-z0-9._-]+$';

/** Of dashboards. The size of a config is that of its JSON. */
export const DASHBOARD_LIMITS = {
  dashboards: 50,
  sections: 50,
  cardsPerSection: 200,
  cards: 500,
  items: 64,
  nameLength: 64,
  titleLength: 64,
  configBytes: 8 * 1024,
} as const;

/** Of automations. Durations are in milliseconds; a text counts in bytes of UTF-8. */
export const AUTOMATION_LIMITS = {
  automations: 100,
  nameLength: 64,
  noteLength: 100,
  textBytes: 64 * 1024,
  triggers: 20,
  /** Every condition of an automation, those inside others included. */
  conditions: 200,
  /** Every action, those inside others included. */
  actions: 500,
  /** Of actions inside actions, and of conditions inside conditions. */
  depth: 8,
  branches: 8,
  patternPoints: 1_000,
  repeats: 1_000_000,
  shortestWaitMs: 100,
  longestWaitMs: 7 * 86_400_000,
  /** Of a change over time or a pattern. */
  longestMoveMs: 86_400_000,
  /** At the same time, and scripts among them: each is a process. */
  runs: 20,
  scripts: 4,
  /** What a script may have under way at once. */
  scriptCalls: 16,
  scriptMemoryMb: 32,
  /** Beyond a burst, actions go no faster than that. */
  actionsPerSecond: 20,
  actionsBurst: 50,
  /** Between two starts that nobody asked for by hand. */
  shortestRestartMs: 1_000,
  logLines: 100,
} as const;
