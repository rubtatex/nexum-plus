import { isErrorNamed } from './errors.ts';
import type { DeviceCard } from './blocks.ts';
import type { PatternFrame, PatternSupport } from './pattern.ts';

/** Lists are exported as values so that the server validates against the same ones. */

/**
 * What a capability does, for cards, automations and assistants. The kind says how to draw it, the
 * role says what it means. Use `other` rather than a role that is only close.
 */
export const CAPABILITY_ROLES = [
  // Outputs felt by the wearer
  'vibration',
  'estim_intensity',
  'shock',
  'rotation',
  'oscillation',
  'stroke',
  'constriction',
  'inflation',
  'suction',
  'heat',
  // Restraint
  'lock',
  // Parameters of an output
  'mode',
  'frequency',
  'pulse_width',
  'speed',
  'range',
  'ramp',
  // Around the wearer
  'fluid',
  'light',
  'sound',
  'speech',
  'message',
  'power',
  'other',
] as const;
export type CapabilityRole = (typeof CAPABILITY_ROLES)[number];

export const ATTRIBUTE_ROLES = [
  'battery',
  'signal',
  'temperature',
  'pressure',
  'force',
  'heart_rate',
  'breathing_rate',
  'motion',
  'position',
  'contact',
  'duration',
  'status',
  'other',
] as const;
export type AttributeRole = (typeof ATTRIBUTE_ROLES)[number];

/**
 * - `none`: no effect on anybody (a light);
 * - `low`: felt, harmless whatever the value;
 * - `high`: can hurt when misused (e-stim, constriction, shock);
 * - `critical`: can injure or trap (inflation, heat, a lock).
 */
export const SENSITIVITIES = ['none', 'low', 'high', 'critical'] as const;
export type Sensitivity = (typeof SENSITIVITIES)[number];

/** What the device does by itself when the link is lost. */
export const LINK_LOSS_BEHAVIOURS = ['stops', 'keeps', 'unknown'] as const;
export type LinkLossBehaviour = (typeof LINK_LOSS_BEHAVIOURS)[number];

export interface Option {
  value: string;
  label: string;
}

interface AttributeBase {
  /** Lower case letters, digits and underscores; unique among the attributes of the device. */
  key: string;
  name: string;
  role: AttributeRole;
}

/** A value that is only read. */
export type Attribute = AttributeBase &
  (
    | { kind: 'number'; unit?: string; min?: number; max?: number }
    | { kind: 'boolean' }
    | { kind: 'text' }
    | { kind: 'choice'; options: Option[] }
  );

/** Milliseconds. */
export interface DurationRange {
  min: number;
  max: number;
  default: number;
}

/** Enforced by the server, whoever sends the command. Users may only set stricter ones. */
export interface CapabilityLimits {
  /** Highest value ever sent. Numeric kinds only; required for them from sensitivity `high`. */
  max?: number;
  /** Highest rise per second, in the unit of the capability. Kind `level` only. */
  maxRise?: number;
  /**
   * How long it may stay away from its safe value before the server brings it back, in milliseconds.
   * `null` states that no such limit is needed. For kinds without a number it is the limit that must
   * be stated from sensitivity `high`.
   */
  maxActiveMs?: number | null;
}

/**
 * A cautious limit to start from, for hardware whose full range is more than anybody should meet by
 * surprise. It becomes a limit of the user, once: they may raise it up to `limits`, or remove it.
 */
export interface InitialLimit {
  /** Numeric kinds only. No higher than `limits.max`. */
  max?: number;
  /** Kind `level` only. No faster than `limits.maxRise`. */
  maxRise?: number;
}

interface CapabilityBase {
  /** Lower case letters, digits and underscores; unique among the capabilities of the device. */
  key: string;
  name: string;
  role: CapabilityRole;
  sensitivity: Sensitivity;
  /** Capabilities with the same group are shown together: "Channel A". */
  group?: string;
  /** Only has an effect while that `choice` has one of these values. Describes, forbids nothing. */
  when?: { capability: string; in: string[] };
  /** Required from sensitivity `high`. */
  limits?: CapabilityLimits;
  /** Applied the first time a device is described with it. */
  initialLimit?: InitialLimit;
  /** Required from sensitivity `high`. */
  linkLoss?: LinkLossBehaviour;
  /**
   * Only for the role `lock`: whoever configures the device may choose that a general stop leaves it as it
   * is. It goes to its safe value by default, and always does when the device is released.
   */
  isStopOptional?: boolean;
  /**
   * For what the integration cannot judge, such as an output that only its builder knows: whoever configures
   * the device may choose its `safeValue` and its `sensitivity`. Declare the most cautious ones, and what is
   * required from sensitivity `high` in any case. The driver must provide `stop`, and use the `safeValues` it
   * is given there.
   */
  isAdjustable?: boolean;
  /**
   * For what no program may do by itself, such as putting a device back to work after its emergency stop. The server accepts
   * it from a person signed in to the interface and from an API token, within their rights. It refuses it, with the code
   * `person_only`, from automations and from whatever comes through the MCP endpoint, and nobody plays a pattern on it. The
   * server never sends it by itself: `safeValue` must be `null`, and it goes with neither `pattern`, `isStopOptional` nor
   * `isAdjustable`. Since 1.1: an earlier server refuses the description, so only declare it when `audio` is there.
   */
  isPersonOnly?: boolean;
}

/** An intensity, drawn as a slider. The range may be signed: a direction and a strength. */
export interface LevelCapability extends CapabilityBase {
  kind: 'level';
  min: number;
  max: number;
  step: number;
  unit?: string;
  /** `null` for what is a place rather than an intensity, such as a servo without a speed. */
  safeValue: number | null;
  /** Absent for hardware that only takes one value at a time. */
  pattern?: PatternSupport;
}

/** A place to reach, over a duration given with each command. */
export interface PositionCapability extends CapabilityBase {
  kind: 'position';
  min: number;
  max: number;
  step: number;
  unit?: string;
  duration: DurationRange;
  /** `null`: moving is not safer than staying. */
  safeValue: number | null;
  /** Absent for hardware that only takes one move at a time. */
  pattern?: PatternSupport;
}

export interface ToggleCapability extends CapabilityBase {
  kind: 'toggle';
  safeValue: boolean | null;
}

export interface ChoiceCapability extends CapabilityBase {
  kind: 'choice';
  options: Option[];
  safeValue: string | null;
}

/** Something that happens once, possibly for a duration given with the command. It has no value. */
export interface ActionCapability extends CapabilityBase {
  kind: 'action';
  duration?: DurationRange;
  safeValue: null;
}

/** A setting that is typed rather than slid: a frequency, a pulse width. */
export interface NumberCapability extends CapabilityBase {
  kind: 'number';
  min: number;
  max: number;
  step: number;
  unit?: string;
  safeValue: number | null;
}

/** Text the device shows or says. */
export interface TextCapability extends CapabilityBase {
  kind: 'text';
  maxLength: number;
  safeValue: string | null;
}

/**
 * Something that can be driven.
 *
 * `safeValue` is what the general stop, a removal and a server shutdown send. `null` means that
 * nothing needs to be sent, which suits a mode or a frequency. From sensitivity `high`, `null` is
 * only accepted when the driver provides its own `stop`.
 */
export type Capability =
  | LevelCapability
  | PositionCapability
  | ToggleCapability
  | ChoiceCapability
  | ActionCapability
  | NumberCapability
  | TextCapability;

export type CapabilityKind = Capability['kind'];

/** `null` for an action, and for a value nobody knows. */
export type CapabilityValue = number | boolean | string | null;
export type AttributeValue = number | boolean | string | null;

export interface DeviceInfo {
  manufacturer?: string;
  model?: string;
  firmware?: string;
  hardware?: string;
  serialNumber?: string;
}

export interface DeviceDescriptor {
  /**
   * Identifies the device among all those of the integration, for good: a Bluetooth address, a serial
   * number. The device keeps its id, name and limits as long as this does not change.
   */
  key: string;
  /** Used the first time only: the user may rename the device afterwards. */
  name: string;
  info?: DeviceInfo;
  attributes?: Attribute[];
  capabilities?: Capability[];
  /** What it can be shown with besides the plain device card, 32 at most. */
  cards?: DeviceCard[];
  /** Shortest time between two commands to one capability, in milliseconds. 50 by default. */
  minCommandIntervalMs?: number;
  /**
   * It makes sounds with `audio.play`: people then choose where they are heard. Since 1.1: an earlier server refuses the
   * description, so only set it when `audio` is there.
   */
  playsAudio?: boolean;
}

export interface DriverCommand {
  capability: string;
  value: CapabilityValue;
  /** Set for a position, and for an action that has a duration. */
  durationMs?: number;
}

/** `confirmed`: the device acknowledged. `sent`: it left, but the device does not acknowledge. */
export type Delivery = 'confirmed' | 'sent';

/**
 * What `send` and `play` throw when the device cannot do that at the moment, for a reason worth telling:
 * whoever sent the command reads the message. It is in English and translated like every other text of the
 * integration. Throw anything else for a failure nobody can act upon.
 */
export class CommandRefusal extends Error {
  override readonly name = 'CommandRefusal';
  /** For programs: lower case letters, digits and underscores. */
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }

  /** Whichever copy of the SDK made it: a community integration comes with its own. */
  static override [Symbol.hasInstance](value: unknown): boolean {
    return this === CommandRefusal ? isErrorNamed('CommandRefusal', value) : super[Symbol.hasInstance](value);
  }
}

export interface StopOptions {
  keep: readonly string[];
  safeValues: Readonly<Record<string, CapabilityValue>>;
}

/** How the server drives a device. Provided by the integration. */
export interface DeviceDriver {
  /**
   * Sends a command, in the order of the calls. Values are already validated and limited. Rejects
   * when the command could not be sent, with a `CommandRefusal` when the device refuses it.
   */
  send(command: DriverCommand): Promise<Delivery>;
  /**
   * Required when a capability declares `pattern`. Called at the rhythm the frames last, one at a time: a
   * frame is skipped rather than late when the previous call took too long. What a frame still holds must be
   * dropped as soon as `send` is called for the same capability, or `stop`. After the last frame of a level,
   * `send` gives the value to hold.
   */
  play?(frame: PatternFrame): Promise<Delivery>;
  /**
   * Stops everything at once, when the device has something faster than one safe value per capability.
   * If it fails or takes too long, the safe values are sent. The capabilities in `keep` must be left as
   * they are: only those that declare `isStopOptional` can be there. `safeValues` has the safe value of every
   * capability by key, `null` for nothing to send: the declared one, unless `isAdjustable` let a person choose.
   */
  stop?(options: StopOptions): Promise<Delivery>;
  /**
   * The highest value that may be sent to each numeric capability, by key: the lowest of its range, of what
   * the description declares and of what the user chose. Only for a device that has a ceiling of its own to
   * keep in step: values sent never exceed these anyway. Called with all of them by `addDevice`, before it
   * returns, then each time one changes, reachable or not.
   */
  setCeilings?(ceilings: Readonly<Record<string, number>>): void | Promise<void>;
  /**
   * Called when someone looks at the device while it is available; returns how to end. Read whatever
   * has to be polled only in between.
   */
  watch?(): () => void;
}

export interface ReportedValues {
  attributes?: Record<string, AttributeValue>;
  capabilities?: Record<string, CapabilityValue>;
}

/** How the integration tells the server about a device. Every call is ignored after the teardown. */
export interface DeviceHandle {
  /** The id users and the API know it by. */
  readonly id: string;
  /**
   * The device answers. Report the values it has: the server does not send the previous ones again,
   * and brings what is not reported to its safe value, unless the device did so when the link was lost.
   */
  setAvailable: (values?: ReportedValues) => void;
  setUnavailable: () => void;
  /**
   * Values that changed by themselves: a sensor, a knob turned on the device. A value reported while `send`
   * runs for the same capability wins over the one being sent, so do not report there what was read before.
   */
  report: (values: ReportedValues) => void;
  /**
   * The device itself changed these capabilities, and what was under way no longer applies: a change of
   * mode that puts its outputs back to 0. Like `report`, and also forgets the rise, the pattern and the
   * commands waiting, except one that asks for less than the value given.
   */
  override: (capabilities: Record<string, CapabilityValue>) => void;
  /** Replaces the description, for example once the firmware is known. The key cannot change. */
  describe: (descriptor: DeviceDescriptor) => void;
  /** Completes what is known of the hardware, such as its firmware, without disturbing anything under way. */
  setInfo: (info: DeviceInfo) => void;
}
