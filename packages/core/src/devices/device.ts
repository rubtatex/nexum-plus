import {
  CommandRefusal,
  type Attribute,
  type AttributeValue,
  type Capability,
  type CapabilityValue,
  type Delivery,
  type DeviceDriver,
  type DriverCommand,
  type FramePoint,
  type ReportedValues,
} from '@nexumplus/sdk';
import { ApiError } from '../api/errors.ts';
import type { TopicWriter } from '../state/state-store.ts';
import type { AdjustmentRecord, DeviceRecord, LimitRecord } from '../storage/storage.ts';
import { adjustDescriptor, isSensitive, type CompleteDescriptor } from './descriptor.ts';
import { DeliveryTimeout, Output } from './output.ts';
import { PatternPlayer, type Pattern, type PlayableCapability, type ValueRules } from './pattern.ts';
import { applyCeiling, isNumeric, limitInForce, type NumericCapability } from './values.ts';

const COMMAND_TIMEOUT_MS = 5_000;
/** A frame that late is worth nothing. */
const FRAME_TIMEOUT_MS = 1_000;
/** Twice at most, one after the other: a shutdown must fit in the time the service is given. */
const STOP_TIMEOUT_MS = 1_500;

export type StopOutcome = 'confirmed' | 'unconfirmed' | 'not_sent';

export interface DeviceTimeouts {
  commandMs?: number;
  stopMs?: number;
}

export interface DeviceOptions {
  record: DeviceRecord;
  descriptor: CompleteDescriptor;
  limits: LimitRecord[];
  adjustments: AdjustmentRecord[];
  /** Capabilities a general stop leaves as they are. */
  keptAtStop: string[];
  /** Where it is heard; null: where the server is by default. */
  audioTargets: string[] | null;
  /** Live values, under the keys described in `docs/architecture.md`. */
  topic: TopicWriter;
  timeouts?: DeviceTimeouts | undefined;
  /** Called when the name, the availability or the activity may have changed. */
  onSummaryChange: (device: Device) => void;
  onError: (error: unknown, message: string) => void;
  /**
   * Called with each value of an attribute or a capability, and with null when nobody knows it any more. What a
   * driver only reads while someone looks is known at the moment it is read, then no longer.
   */
  onReading?: ((device: Device, source: ReadingSource, key: string, value: AttributeValue) => void) | undefined;
}

export type ReadingSource = 'attribute' | 'capability';

/** Lowers a value to what whoever asked for it may use at the moment. */
export type CallerLimit = (capability: Capability, value: CapabilityValue) => CapabilityValue;

/** A device the user added, whether or not it can be reached at the moment. */
export class Device {
  readonly id: string;
  readonly entryId: string;
  readonly integrationId: string;
  readonly key: string;
  readonly #options: DeviceOptions;
  readonly #topic: TopicWriter;
  readonly #limits: Map<string, LimitRecord>;
  readonly #keptAtStop: Set<string>;
  #audioTargets: string[] | null;
  /** What each output does with its latest sound, for those with something to tell. */
  readonly #soundStates = new Map<string, string>();
  readonly #outputs = new Map<string, Output>();
  readonly #attributes = new Map<string, AttributeValue>();
  #name: string;
  /** As the integration describes it. */
  #declared: CompleteDescriptor;
  /** The same, with what users adjusted: the one that counts. */
  #descriptor: CompleteDescriptor;
  readonly #adjustments: Map<string, AdjustmentRecord>;
  #driver: DeviceDriver | undefined;
  /** What the driver was last told, to say only what changes. */
  #toldCeilings: string | undefined;
  #available = false;
  #revision = 1;
  #stopWatching: (() => void) | undefined;
  #isWatched = false;

  constructor(options: DeviceOptions) {
    const { record } = options;
    this.id = record.id;
    this.entryId = record.entryId;
    this.integrationId = record.integrationId;
    this.key = record.key;
    this.#options = options;
    this.#topic = options.topic;
    this.#name = record.name;
    this.#limits = new Map(options.limits.map((limit) => [limit.capability, limit]));
    this.#keptAtStop = new Set(options.keptAtStop);
    this.#audioTargets = options.audioTargets;
    this.#adjustments = new Map(options.adjustments.map((adjustment) => [adjustment.capability, adjustment]));
    this.#declared = options.descriptor;
    this.#descriptor = adjustDescriptor(options.descriptor, this.#adjustments);
    this.#topic.update({ name: this.#name, available: false, revision: this.#revision });
    this.#build();
  }

  get name(): string {
    return this.#name;
  }

  get descriptor(): CompleteDescriptor {
    return this.#descriptor;
  }

  /** Without what users adjusted. */
  get declared(): CompleteDescriptor {
    return this.#declared;
  }

  get adjustments(): AdjustmentRecord[] {
    return [...this.#adjustments.values()];
  }

  get available(): boolean {
    return this.#available;
  }

  get revision(): number {
    return this.#revision;
  }

  get userLimits(): LimitRecord[] {
    return [...this.#limits.values()];
  }

  /** Capabilities that someone chose to leave as they are at a general stop. */
  get keptAtStop(): string[] {
    return this.#descriptor.capabilities
      .filter(({ key, isStopOptional }) => isStopOptional && this.#keptAtStop.has(key))
      .map(({ key }) => key);
  }

  /** Whether the values of its attributes are kept up to date at the moment, as far as is known. */
  get isMeasured(): boolean {
    return this.#available && (this.#isWatched || !this.#driver?.watch);
  }

  /** Whether an integration is in charge of it at the moment, reachable or not. */
  get isAttached(): boolean {
    return this.#driver !== undefined;
  }

  /** Whether something is away from its safe value, as far as is known. */
  get isActive(): boolean {
    return this.#descriptor.capabilities.some(({ key, safeValue }) => {
      const output = this.#outputs.get(key);
      const current = output?.current ?? null;
      if (output?.isPlaying) return true;
      return safeValue !== null && current !== null && current !== safeValue;
    });
  }

  /**
   * The same, taking no chance: something sensitive without a known safe value counts from the moment it has a value
   * that is not nothing.
   */
  get mayBeActive(): boolean {
    return (
      this.isActive ||
      this.#descriptor.capabilities.some(
        ({ key, safeValue, sensitivity }) => safeValue === null && isSensitive(sensitivity) && Boolean(this.#outputs.get(key)?.current),
      )
    );
  }

  findCapability(key: string): Capability | undefined {
    return this.#descriptor.capabilities.find((capability) => capability.key === key);
  }

  rename(name: string): void {
    this.#name = name;
    this.#topic.set('name', name);
    this.#options.onSummaryChange(this);
  }

  // --- For the integration

  attach(driver: DeviceDriver): void {
    this.#driver = driver;
    this.#toldCeilings = undefined;
  }

  /** For a device that has a ceiling of its own. The limits are enforced here in any case. */
  tellCeilings(): void {
    const driver = this.#driver;
    if (!driver?.setCeilings) return;
    const ceilings = Object.fromEntries(
      this.#descriptor.capabilities.filter(isNumeric).map((capability) => [capability.key, this.maxOf(capability)!]),
    );
    const told = JSON.stringify(ceilings);
    if (told === this.#toldCeilings) return;
    this.#toldCeilings = told;
    void (async () => driver.setCeilings!(ceilings))().catch((error: unknown) => {
      this.#options.onError(error, 'the device was not told its limits');
    });
  }

  /** Refuses commands from now on, and makes everything safe while the driver can still be used. */
  async retire(): Promise<void> {
    this.setUnavailable();
    await this.stop(new ApiError(409, 'device_unavailable', 'The device is being released'));
  }

  detach(): void {
    this.setUnavailable();
    this.#driver = undefined;
  }

  describe(declared: CompleteDescriptor): void {
    this.#declared = declared;
    const descriptor = adjustDescriptor(declared, this.#adjustments);
    if (JSON.stringify(descriptor) === JSON.stringify(this.#descriptor)) return;
    const withoutLooks = (described: CompleteDescriptor) => JSON.stringify({ ...described, info: null, cards: null });
    if (withoutLooks(descriptor) === withoutLooks(this.#descriptor)) {
      // Nothing under way depends on it.
      this.#setDescriptor(descriptor);
      return;
    }
    // Values are read back under the new description; anything being sent followed the old one.
    const previous: ReportedValues = {
      attributes: Object.fromEntries(this.#attributes),
      capabilities: Object.fromEntries([...this.#outputs].map(([key, output]) => [key, output.current])),
    };
    this.#clear(new ApiError(409, 'device_changed', 'The device changed while the command was being sent'));
    this.#setDescriptor(descriptor);
    this.#build();
    if (this.#available) this.#take(previous);
    this.tellCeilings();
    this.#options.onSummaryChange(this);
  }

  /** Returns false when it already was: the values are then only taken into account. */
  setAvailable(values: ReportedValues): boolean {
    if (this.#available) {
      this.#take(values);
      return false;
    }
    this.#available = true;
    this.#topic.set('available', true);
    for (const { key, linkLoss, safeValue } of this.#descriptor.capabilities) {
      if (linkLoss === 'stops' && safeValue !== null) this.#outputs.get(key)?.setCurrent(safeValue);
    }
    this.#take(values);
    this.#updateWatching();
    return true;
  }

  /** Previous values are not sent again after an absence: what is still unknown is made safe. */
  makeUnknownSafe(): void {
    for (const { key, safeValue } of this.#descriptor.capabilities) {
      const output = this.#outputs.get(key);
      if (output?.current === null && safeValue !== null) output.impose(safeValue);
    }
  }

  setUnavailable(): void {
    if (!this.#available) return;
    this.#available = false;
    this.#topic.set('available', false);
    // Nobody knows them any more.
    for (const output of this.#outputs.values()) output.setCurrent(null);
    this.#resetOutputs(new ApiError(409, 'device_unavailable', 'The device became unreachable'));
    this.#updateWatching();
    this.#attributes.clear();
    for (const { key } of this.#descriptor.attributes) this.#topic.set(`attribute.${key}`, null);
    this.#forgetReadings();
    this.#options.onSummaryChange(this);
  }

  report(values: ReportedValues): void {
    if (this.#available) this.#take(values);
  }

  /** Same, when the device put an end to what was under way. */
  override(capabilities: Record<string, CapabilityValue>): void {
    if (this.#available) this.#takeCapabilities(capabilities, (output, value) => output.override(value));
    this.#options.onSummaryChange(this);
  }

  // --- For clients

  /** Attributes that must be polled are only read between these two calls. */
  startWatching(): void {
    this.#isWatched = true;
    this.#updateWatching();
  }

  endWatching(): void {
    this.#isWatched = false;
    this.#updateWatching();
    if (!this.isMeasured) this.#forgetReadings();
  }

  /** The value and duration must have been checked. `limit` is that of whoever asks, as long as it lasts. */
  submit(capability: Capability, value: CapabilityValue, durationMs: number | undefined, limit?: CallerLimit) {
    return this.#requireOutput(capability.key).submit(value, durationMs, limit && ((next) => limit(capability, next)));
  }

  /** The pattern must have been checked. Resolves once it has begun. */
  play(capability: PlayableCapability, pattern: Required<Pattern>, limit?: CallerLimit) {
    const companions = (capability.pattern?.with ?? [])
      .map((key) => this.findCapability(key))
      .filter((companion): companion is NumericCapability => companion !== undefined && isNumeric(companion))
      .map((companion) => ({ capability: companion, rules: this.#rulesOf(companion, limit) }));
    const { minCommandIntervalMs: minIntervalMs } = this.#descriptor;
    const player = new PatternPlayer({
      capability,
      pattern,
      minIntervalMs,
      rules: this.#rulesOf(capability, limit),
      companions,
    });
    return this.#requireOutput(capability.key).play(player);
  }

  /** Goes to the safe value; without one, what was already sent runs out. */
  async endPattern({ key, safeValue }: Capability): Promise<void> {
    const output = this.#requireOutput(key);
    if (safeValue === null) output.endPattern();
    else await output.submit(safeValue, this.#durationOf(key).durationMs);
  }

  /** Whether something asked for is still being carried out: a pattern, a rise, or a value yet to leave. */
  isUnderWay(key: string): boolean {
    return this.#outputs.get(key)?.isUnderWay ?? false;
  }

  /** Puts an end to it and goes to the safe value, if there is one. */
  async withdraw(capability: Capability): Promise<void> {
    if (!this.#available) return;
    if (capability.safeValue === null) this.#outputs.get(capability.key)?.cancel();
    else await this.endPattern(capability);
  }

  /** Call when the limit of whoever plays became stricter: a long move must not go on under the former one. */
  hastenPattern(key: string): void {
    if (this.isPlaying(key)) this.#outputs.get(key)?.applyLimits();
  }

  isPlaying(key: string): boolean {
    return this.#outputs.get(key)?.isPlaying ?? false;
  }

  /** What would be sent for `value` once every limit is applied. */
  applyLimits(capability: Capability, value: CapabilityValue): CapabilityValue {
    if (!isNumeric(capability) || typeof value !== 'number') return value;
    const max = this.maxOf(capability);
    return max === undefined ? value : applyCeiling(capability, value, max);
  }

  maxOf(capability: Capability): number | undefined {
    return isNumeric(capability) ? limitInForce(capability, this.#limits.get(capability.key)?.max) : undefined;
  }

  maxRiseOf(capability: Capability): number | undefined {
    return capability.kind === 'level'
      ? lowest(capability.limits?.maxRise, this.#limits.get(capability.key)?.maxRise)
      : undefined;
  }

  setLimit(limit: LimitRecord): void {
    if (limit.max === null && limit.maxRise === null) this.#limits.delete(limit.capability);
    else this.#limits.set(limit.capability, limit);
    const capability = this.findCapability(limit.capability);
    if (!capability) return;
    this.#publishLimits(capability);
    if (this.#available) this.#requireOutput(capability.key).applyLimits();
    this.tellCeilings();
  }

  /** Must have been checked. What is being sent is dropped. */
  adjust(adjustment: AdjustmentRecord): void {
    const { capability, safeValue, sensitivity } = adjustment;
    if (safeValue === undefined && sensitivity === undefined) this.#adjustments.delete(capability);
    else this.#adjustments.set(capability, adjustment);
    this.describe(this.#declared);
  }

  setKeptAtStop(key: string, isKept: boolean): void {
    if (isKept) this.#keptAtStop.add(key);
    else this.#keptAtStop.delete(key);
    const capability = this.findCapability(key);
    if (capability) this.#publishStopSetting(capability);
  }

  get audioTargets(): string[] | null {
    return this.#audioTargets;
  }

  setAudioTargets(targets: string[] | null): void {
    this.#audioTargets = targets;
    this.renewRevision();
  }

  /** `state` is null once there is nothing to tell. */
  setSoundState(output: string, state: string | null): void {
    if (state === null) {
      this.#soundStates.delete(output);
      this.#topic.delete(`sound.${output}`);
    } else {
      this.#soundStates.set(output, state);
      this.#topic.set(`sound.${output}`, state);
    }
  }

  clearSoundStates(): void {
    for (const output of [...this.#soundStates.keys()]) this.setSoundState(output, null);
  }

  /** Nothing plays any more: only what failed is left to tell. */
  settleSoundStates(): void {
    for (const [output, state] of [...this.#soundStates]) if (state === 'starting' || state === 'playing') this.setSoundState(output, null);
  }

  /**
   * Brings everything to its safe value, except the capabilities in `keep`, whatever is being sent. Tried
   * even on a device believed to be unreachable. Never throws, and always ends.
   */
  async stop(error: Error, keep: readonly string[] = []): Promise<StopOutcome> {
    for (const { key, safeValue } of this.#descriptor.capabilities) {
      const output = this.#outputs.get(key);
      // Nothing brings it to a known value, and what was being sent may or may not arrive.
      if ((safeValue === null || keep.includes(key)) && output?.isSending) output.setCurrent(null);
    }
    this.#resetOutputs(error);
    const driver = this.#driver;
    if (!driver) return 'not_sent';

    let uncovered: StopOutcome = 'confirmed';
    if (driver.stop) {
      const safeValues = Object.fromEntries(this.#descriptor.capabilities.map(({ key, safeValue }) => [key, safeValue]));
      const outcome = await this.#attempt(() => driver.stop!({ keep, safeValues }));
      if (outcome.isAnswered) {
        for (const { key, safeValue } of this.#descriptor.capabilities) {
          if (safeValue !== null && !keep.includes(key)) this.#noteStopped(key, safeValue);
        }
        return outcome.result;
      }
      // What has no safe value could only be stopped by the driver.
      const isUncovered = ({ sensitivity, safeValue }: Capability) => isSensitive(sensitivity) && safeValue === null;
      if (this.#descriptor.capabilities.some(isUncovered)) uncovered = outcome.result;
    }

    const outcomes = await Promise.all(
      this.#descriptor.capabilities.map(async ({ key, safeValue }): Promise<StopOutcome> => {
        if (safeValue === null || keep.includes(key)) return 'confirmed';
        const outcome = await this.#attempt(() => driver.send({ capability: key, value: safeValue, ...this.#durationOf(key) }));
        this.#noteStopped(key, outcome.isAnswered ? safeValue : null);
        return outcome.result;
      }),
    );
    return worst([uncovered, ...outcomes]);
  }

  /** Capabilities among `keep` that are not at their safe value, or may not be. */
  listAwayFromSafe(keep: readonly string[]): { capability: string; value: CapabilityValue }[] {
    return this.#descriptor.capabilities
      .filter(({ key, safeValue }) => keep.includes(key) && this.#outputs.get(key)?.current !== safeValue)
      .map(({ key }) => ({ capability: key, value: this.#outputs.get(key)?.current ?? null }));
  }

  // ---

  /** For what comes with the description without being in it: the address of its cards. */
  renewRevision(): void {
    this.#setDescriptor(this.#descriptor);
  }

  #setDescriptor(descriptor: CompleteDescriptor): void {
    this.#descriptor = descriptor;
    this.#revision += 1;
    this.#topic.set('revision', this.#revision);
  }

  #rulesOf(capability: NumericCapability, limit?: CallerLimit): ValueRules {
    return {
      limit: (value) => {
        const allowed = this.applyLimits(capability, value);
        return Number(limit ? limit(capability, allowed) : allowed);
      },
      maxRise: () => this.maxRiseOf(capability),
      current: () => {
        const current = this.#outputs.get(capability.key)?.current;
        return typeof current === 'number' ? current : undefined;
      },
    };
  }

  /** On the rhythm of what already plays, so that the device receives everything for one moment together. */
  #alignStart(earliestAt: number, frameMs: number): number {
    for (const output of this.#outputs.values()) {
      const { playingSince } = output;
      if (playingSince === undefined) continue;
      return playingSince + Math.ceil((earliestAt - playingSince) / frameMs) * frameMs;
    }
    return earliestAt;
  }

  #noteStopped(key: string, value: CapabilityValue): void {
    if (!this.#available) return;
    this.#outputs.get(key)?.setCurrent(value);
    this.#options.onSummaryChange(this);
  }

  #durationOf(key: string): { durationMs?: number } {
    const capability = this.findCapability(key);
    return capability?.kind === 'position' ? { durationMs: capability.duration.default } : {};
  }

  /** `isAnswered` is false when the integration failed or stayed silent. */
  async #attempt(send: () => Promise<Delivery>): Promise<{ isAnswered: boolean; result: StopOutcome }> {
    try {
      const delivery = await withTimeout(send, this.#options.timeouts?.stopMs ?? STOP_TIMEOUT_MS);
      return { isAnswered: true, result: delivery === 'confirmed' ? 'confirmed' : 'unconfirmed' };
    } catch (error) {
      if (this.#available) this.#options.onError(error, 'could not stop properly');
      // Without an answer it may have left, unless the device was already known to be out of reach.
      const mayHaveLeft = error instanceof DeliveryTimeout && this.#available;
      return { isAnswered: false, result: mayHaveLeft ? 'unconfirmed' : 'not_sent' };
    }
  }

  #send(command: DriverCommand): Promise<Delivery> {
    const timeoutMs = this.#options.timeouts?.commandMs ?? COMMAND_TIMEOUT_MS;
    return this.#deliver((driver) => driver.send(command), timeoutMs);
  }

  #play(capability: string, points: FramePoint[]): Promise<Delivery> {
    return this.#deliver((driver) => driver.play!({ capability, points }), FRAME_TIMEOUT_MS);
  }

  async #deliver(send: (driver: DeviceDriver) => Promise<Delivery>, timeoutMs: number): Promise<Delivery> {
    const driver = this.#driver;
    if (!driver) throw new ApiError(409, 'device_unavailable', 'The device is unreachable');
    try {
      return await withTimeout(() => send(driver), timeoutMs);
    } catch (error) {
      if (error instanceof DeliveryTimeout) throw error;
      this.#options.onError(error, 'command not sent');
      if (error instanceof CommandRefusal) {
        const refusal = { integration: this.integrationId, code: error.code };
        throw new ApiError(409, 'command_refused', error.message, { refusal });
      }
      throw new ApiError(502, 'delivery_failed', 'The command could not be sent to the device');
    }
  }

  #take({ attributes = {}, capabilities = {} }: ReportedValues): void {
    for (const attribute of this.#descriptor.attributes) {
      const value = attributes[attribute.key];
      if (value !== undefined && fitsAttribute(attribute, value)) {
        this.#attributes.set(attribute.key, value);
        this.#topic.set(`attribute.${attribute.key}`, value);
        this.#options.onReading?.(this, 'attribute', attribute.key, value);
        if (!this.isMeasured) this.#options.onReading?.(this, 'attribute', attribute.key, null);
      }
    }
    this.#takeCapabilities(capabilities, (output, value) => output.setCurrent(value));
    this.#options.onSummaryChange(this);
  }

  #takeCapabilities(
    values: Record<string, CapabilityValue>,
    take: (output: Output, value: CapabilityValue) => void,
  ): void {
    for (const capability of this.#descriptor.capabilities) {
      const value = values[capability.key];
      if (value !== undefined && fitsCapability(capability, value)) take(this.#requireOutput(capability.key), value);
    }
  }

  #build(): void {
    const { attributes, capabilities, minCommandIntervalMs } = this.#descriptor;
    for (const { key } of attributes) this.#topic.set(`attribute.${key}`, null);
    for (const capability of capabilities) {
      const { key } = capability;
      const isFed = 'pattern' in capability && capability.pattern !== undefined;
      const output = new Output({
        capability,
        minIntervalMs: minCommandIntervalMs,
        send: (value, durationMs) =>
          this.#send({ capability: key, value, ...(durationMs !== undefined && { durationMs }) }),
        play: isFed ? (points) => this.#play(key, points) : undefined,
        alignStart: (earliestAt, frameMs) => (isFed ? this.#alignStart(earliestAt, frameMs) : earliestAt),
        limit: (value) => this.applyLimits(capability, value),
        maxRise: () => this.maxRiseOf(capability),
        onValue: (value) => {
          this.#topic.set(`capability.${key}`, value);
          this.#options.onReading?.(this, 'capability', key, value);
          this.#options.onSummaryChange(this);
        },
        onPlaying: (player) => {
          if (player) this.#topic.set(`pattern.${key}`, player.isLoop ? 'loop' : 'once');
          else this.#topic.delete(`pattern.${key}`);
          this.#options.onSummaryChange(this);
        },
        // Failures of the link are already reported where they happen.
        onError: () => {},
      });
      this.#outputs.set(key, output);
      if (capability.kind !== 'action') this.#topic.set(`capability.${key}`, null);
      this.#publishLimits(capability);
      this.#publishStopSetting(capability);
    }
  }

  #forgetReadings(): void {
    for (const { key } of this.#descriptor.attributes) this.#options.onReading?.(this, 'attribute', key, null);
  }

  #clear(error: Error): void {
    this.#resetOutputs(error);
    this.#forgetReadings();
    for (const { key } of this.#descriptor.capabilities) this.#options.onReading?.(this, 'capability', key, null);
    this.#outputs.clear();
    this.#attributes.clear();
    for (const { key } of this.#descriptor.attributes) this.#topic.delete(`attribute.${key}`);
    for (const { key } of this.#descriptor.capabilities) {
      const names = [`capability.${key}`, `limit.${key}.max`, `limit.${key}.maxRise`, `kept.${key}`];
      for (const name of names) this.#topic.delete(name);
    }
  }

  #publishStopSetting({ key, isStopOptional }: Capability): void {
    if (isStopOptional) this.#topic.set(`kept.${key}`, this.#keptAtStop.has(key));
  }

  #publishLimits(capability: Capability): void {
    if (!isNumeric(capability)) return;
    this.#topic.set(`limit.${capability.key}.max`, this.maxOf(capability) ?? null);
    if (capability.kind === 'level') {
      this.#topic.set(`limit.${capability.key}.maxRise`, this.maxRiseOf(capability) ?? null);
    }
  }

  #resetOutputs(error: Error): void {
    for (const output of this.#outputs.values()) output.reset(error);
  }

  #requireOutput(key: string): Output {
    const output = this.#outputs.get(key);
    if (!output) throw new Error(`No output for "${key}"`);
    return output;
  }

  /** Reads what must be polled while someone looks at a device that answers. */
  #updateWatching(): void {
    const shouldWatch = this.#isWatched && this.#available;
    if (shouldWatch === (this.#stopWatching !== undefined)) return;
    try {
      if (shouldWatch) {
        this.#stopWatching = this.#driver?.watch?.() ?? (() => {});
      } else {
        const stop = this.#stopWatching;
        this.#stopWatching = undefined;
        stop?.();
      }
    } catch (error) {
      // The rest of the device can still be shown.
      this.#options.onError(error, 'could not start or stop reading');
    }
  }
}

/** Also turns something thrown before the promise exists into a rejection. */
function withTimeout<T>(work: () => Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new DeliveryTimeout()), timeoutMs);
    new Promise<T>((start) => start(work())).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

function worst(outcomes: readonly StopOutcome[]): StopOutcome {
  if (outcomes.includes('not_sent')) return 'not_sent';
  return outcomes.includes('unconfirmed') ? 'unconfirmed' : 'confirmed';
}

function lowest(...values: (number | null | undefined)[]): number | undefined {
  const known = values.filter((value) => typeof value === 'number');
  return known.length > 0 ? Math.min(...known) : undefined;
}

function fitsAttribute(attribute: Attribute, value: AttributeValue): boolean {
  if (value === null) return true;
  return typeof value === (attribute.kind === 'text' || attribute.kind === 'choice' ? 'string' : attribute.kind);
}

function fitsCapability(capability: Capability, value: CapabilityValue): boolean {
  if (capability.kind === 'action') return false;
  if (value === null) return true;
  if (isNumeric(capability)) return typeof value === 'number' && Number.isFinite(value);
  return typeof value === (capability.kind === 'toggle' ? 'boolean' : 'string');
}
