import type { CapabilityValue } from '@nexumplus/sdk';

/**
 * What the text of an automation says, as data: the same keys and values as in the YAML, nothing completed nor
 * converted, so that an editor can work on either. `validate.ts` says what is accepted.
 */
export type AutomationContent = RunnableContent | LinkedContent;

/** What can be checked against devices and run: rules without any blueprint in them, or a script. See `blueprints/expand.ts`. */
export type RunnableContent = {
  /** What happens when it is started while it runs. `ignore` when absent. */
  when_running?: 'ignore' | 'restart';
  /** Any of them starts it. It can always be started by hand. */
  triggers?: Trigger[];
  /** All must be met when a trigger fires. They do not count for a start by hand. */
  conditions?: Condition[];
  /**
   * Without it, nothing but a person may start an automation that moves something critical away from its safe
   * value: nobody would be there to confirm. A list accepts only the capabilities it names, `box.lock`: the one way
   * where a blueprint is used, since a later version of it may drive others.
   */
  allow_critical_unattended?: boolean | string[];
} & ({ actions: Action[] } | { uses: ScriptUses; script: string });

/** An automation made from a blueprint: which one, and what was put in its inputs. The rest is the blueprint's. */
export interface LinkedContent {
  blueprint: string;
  with?: InputValues;
  allow_critical_unattended?: boolean | string[];
}

/** By the key of the input. */
export type InputValues = Record<string, Exclude<CapabilityValue, null>>;

/** Everything a script may touch. */
export interface ScriptUses {
  /** Capabilities it drives, and may read: `box.level`. */
  drives?: string[];
  /** Capabilities it only reads. */
  capabilities?: string[];
  /** Attributes it reads: `box.battery`. */
  attributes?: string[];
}

/** Such as `1h30m`, `10s`, `1.5s` or `500ms`. */
export type Duration = string;
/** Drawn between two bounds, both included, each time it is needed. */
export interface Range<Bound> {
  between: [Bound, Bound];
}
export type Day = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

/** `is`, or `above`, `below` or both. */
interface Comparison {
  is?: Exclude<CapabilityValue, null>;
  above?: number;
  below?: number;
}

/** Of a device: `<device>.<key>`. */
type Source = { capability: string } | { attribute: string };

export type Condition =
  | (Source & Comparison)
  | { device: string; is: 'available' | 'unavailable' }
  /** `after` included, `before` not. Goes through midnight when `after` is the later. At least one of the three. */
  | { after?: string; before?: string; days?: Day[] }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };

export type Trigger =
  /** Fires nothing: says that a person starts it, with the text of their button when it is not `true`. */
  | { button: true | string }
  | { time: string; days?: Day[] }
  /** Fires when a known value that did not suit gives way to one that does; `changes` for any other value. */
  | (Source & Comparison)
  | (Source & { changes: true })
  | { device: string; becomes: 'available' | 'unavailable' }
  | { automation: string; ends: 'completed' | 'stopped' | 'failed' | 'any' };

export interface Point {
  at: Duration;
  value: number;
  with?: Record<string, number>;
}

/** `note` is shown while it lasts. With `optional`, the run goes on when the device cannot do it. */
export type Action = { note?: string } & (
  | { set: string; to: Exclude<CapabilityValue, null> | Range<number>; over?: Duration | Range<Duration>; optional?: boolean }
  | { act: string; for?: Duration | Range<Duration>; optional?: boolean }
  | {
      play: string;
      points: Point[];
      lasts?: Duration;
      loop?: boolean;
      interpolation?: 'linear' | 'step';
      /** With `loop`: it then ends at the safe value. Without, it goes on behind the actions that follow. */
      for?: Duration | Range<Duration>;
      optional?: boolean;
    }
  | { end_pattern: string; optional?: boolean }
  | { wait: Duration | Range<Duration> }
  | { wait_until: Condition; at_most?: Duration | Range<Duration> }
  | { repeat: number | 'forever' | Range<number>; until?: Condition; actions: Action[] }
  | { choose: { if: Condition; actions: Action[] }[]; else?: Action[] }
  | { pick: { weight?: number; actions: Action[] }[] }
  | { together: { actions: Action[] }[] }
  | { start_automation: string }
  | { stop_automation: string }
  | { finish: 'as_is' | 'safe' }
  /** The actions of a blueprint. Replaced by them before anything is checked or run. */
  | { blueprint: string; with?: InputValues }
);

export const isScript = (content: AutomationContent): content is Extract<AutomationContent, { script: string }> => 'script' in content;

export const isLinked = (content: AutomationContent): content is LinkedContent => 'blueprint' in content;

/** Anything but a button. */
export const startsByItself = ({ triggers = [] }: Pick<RunnableContent, 'triggers'>): boolean => triggers.some((trigger) => !('button' in trigger));

/** What the button that starts it says, when its author chose it. */
export function buttonOf({ triggers = [] }: Pick<RunnableContent, 'triggers'>): string | null {
  const labels = triggers.map((trigger) => ('button' in trigger ? trigger.button : true));
  return labels.find((label) => typeof label === 'string') ?? null;
}

export const isRange = <Bound>(value: unknown): value is Range<Bound> => typeof value === 'object' && value !== null && 'between' in value;

/** Undefined when it is not one. */
export function parseDuration(text: unknown): number | undefined {
  if (typeof text !== 'string' || text === '') return undefined;
  const parts = /^(?:(\d{1,6})h)?(?:(\d{1,8})m)?(?:(\d{1,9}(?:\.\d{1,3})?)s)?(?:(\d{1,12})ms)?$/.exec(text);
  if (!parts) return undefined;
  const [hours, minutes, seconds, milliseconds] = parts.slice(1).map((part) => Number(part ?? 0));
  return Math.round(hours! * 3_600_000 + minutes! * 60_000 + seconds! * 1_000 + milliseconds!);
}

/** Minutes from midnight. Undefined when it is not a time of day. */
export function parseTime(text: unknown): number | undefined {
  const parts = typeof text === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text) : null;
  return parts ? Number(parts[1]) * 60 + Number(parts[2]) : undefined;
}

export interface Target {
  device: string;
  key: string;
}

/** Reads `<device>.<key>`: neither ever has a dot. */
export function parseTarget(text: unknown): Target | undefined {
  const parts = typeof text === 'string' ? /^([a-z0-9_]{1,80})\.([a-z][a-z0-9_]{0,63})$/.exec(text) : null;
  return parts ? { device: parts[1]!, key: parts[2]! } : undefined;
}
