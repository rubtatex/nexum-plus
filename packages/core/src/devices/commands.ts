import type { Capability, CapabilityValue } from '@nexumplus/sdk';
import type { FastifyBaseLogger } from 'fastify';
import type { Accounts, Auth } from '../access/accounts.ts';
import { ceilingFor, programRefusalFor, refusalFor, requireDrivable } from '../access/command-rights.ts';
import type { CeilingSource } from '../access/refusals.ts';
import { ApiError } from '../api/errors.ts';
import type { CallerLimit, Device } from './device.ts';
import type { CommandDelivery } from './output.ts';
import { requirePattern, requirePlayable, type Pattern } from './pattern.ts';
import type { DeviceRegistry } from './registry.ts';
import { applyCeiling, isNumeric, requireDuration, requireValue, snap } from './values.ts';

export interface Command {
  device: string;
  capability: string;
  /** Absent for an action. */
  value?: CapabilityValue | undefined;
  durationMs?: number | undefined;
}

export interface CommandResult {
  device: string;
  capability: string;
  requested: CapabilityValue;
  /** Once limited. A level whose rise is limited gets there progressively. */
  applied: CapabilityValue;
  limited: boolean;
  /** Whose ceiling did it; null when none. */
  limitedBy: CeilingSource | null;
  durationMs: number | null;
  delivery: CommandDelivery;
}

export interface PlayCommand {
  device: string;
  capability: string;
  pattern: Pattern;
}

export interface PlayResult {
  device: string;
  capability: string;
  /** Whether a ceiling lowers some of its points, or of the values that go along. */
  limited: boolean;
  limitedBy: CeilingSource | null;
  durationMs: number;
  loop: boolean;
  delivery: CommandDelivery;
}

/** Published for every command accepted, before it leaves. */
export interface AcceptedCommand {
  at: number;
  userId: string;
  /** Set when an access token was used rather than a session. */
  tokenId: string | null;
  device: string;
  capability: string;
  requested: CapabilityValue;
  applied: CapabilityValue;
  /** Whose ceiling lowered it, or some points of a pattern; null when none did. */
  limitedBy: CeilingSource | null;
  durationMs: number | null;
  /**
   * Set when values over time were asked for, instead of one: both values are then null. `with` has the
   * capabilities that change along, when there are some.
   */
  pattern?: { points: number; loop: boolean; with?: string[] };
  /** Set when an automation asked for it: `userId` and `tokenId` are then those of its owner. */
  automation?: CommandOrigin;
}

/** The run of an automation a command comes from. */
export interface CommandOrigin {
  id: string;
  run: string;
}

/** Which program asks, when it is not directly a person or an API token: the run of an automation, or the MCP endpoint. */
export type ProgramOrigin = CommandOrigin | 'mcp';

/** The kinds of things asked of a device. */
export type CommandKind = 'command' | 'pattern' | 'pattern_end';

/** The values a pattern goes through, once limited. */
export interface PatternValues {
  first: number;
  last: number;
  lowest: number;
  highest: number;
}

/** A command that was refused. It may name something that does not exist. */
export interface RefusedCommand {
  kind: CommandKind;
  device: string;
  /** Null when nobody knows: it was refused before it was read. */
  capability: string | null;
  requested: CapabilityValue;
  code: string;
  automation?: CommandOrigin | undefined;
}

/** Told of everything asked, with who asked. It must be quick, and is never waited for. */
export interface CommandObserver {
  onAccepted: (command: AcceptedCommand, details: { kind: CommandKind; auth: Auth; values?: PatternValues | undefined }) => void;
  /** One accepted before did not reach the device, or the device refused it. `code` is that of the error. */
  onFailed: (command: AcceptedCommand, code: string) => void;
  onRefused: (command: RefusedCommand, auth: Auth) => void;
}

/** What is being asked, until it is done or refused. */
interface Attempt extends Omit<RefusedCommand, 'code' | 'requested'> {
  given: Auth;
  /** Not directly a person nor an API token: some capabilities are refused to it. */
  isProgram: boolean;
  value?: CapabilityValue | undefined;
  accepted?: AcceptedCommand;
}

/** The last thing asked of a capability, by someone who must still be allowed to while it is carried out. */
interface Drive {
  readonly device: Device;
  readonly capability: Capability;
  /** What a pattern changes along with it. */
  readonly companions: readonly string[];
  readonly isProgram: boolean;
  /** As it is at the moment. */
  auth: Auth;
}

export interface CommandsOptions {
  accounts: Accounts;
  devices: DeviceRegistry;
  /** Throws when no command may be sent at the moment, or only others than the one given. */
  requireRunning: (command?: { device: Device; capability: Capability; value: CapabilityValue }) => void;
  /** Called once a command was delivered or failed. */
  onSettled: (device: Device) => void;
  log: FastifyBaseLogger;
}

/** The one way to drive a device, for every kind of client. */
export class Commands {
  readonly #options: CommandsOptions;
  readonly #listeners = new Set<(command: AcceptedCommand) => void>();
  #observer: CommandObserver | undefined;
  /** By device and capability. */
  readonly #drives = new Map<string, Drive>();

  constructor(options: CommandsOptions) {
    this.#options = options;
    options.accounts.onAccessChange((userId) => this.#reviewDrives(userId));
    options.devices.onRedescribe((device) => this.#watchRedescription(device));
  }

  onAccepted(listener: (command: AcceptedCommand) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** There is one: the log. */
  observe(observer: CommandObserver): void {
    this.#observer = observer;
  }

  /** For one that was refused before it came here, for want of a permission. */
  noteRefused(auth: Auth, refused: RefusedCommand): void {
    this.#tell((observer) => observer.onRefused(refused, auth));
  }

  /** Resolves once the command has left, or was replaced by a later one. Rejects with an `ApiError`. */
  execute(given: Auth, command: Command, origin?: ProgramOrigin): Promise<CommandResult> {
    const { device, capability, value } = command;
    return this.#attempt({ kind: 'command', given, device, capability, value, ...toRoad(origin) }, (attempt) => this.#execute(attempt, command));
  }

  async #execute(attempt: Attempt, command: Command): Promise<CommandResult> {
    const { auth, device, capability } = this.#find(attempt.given, command, attempt.isProgram);
    this.#options.requireRunning({ device, capability, value: command.value ?? null });
    const requested = requireValue(capability, command.value ?? null);
    const durationMs = requireDuration(capability, command.durationMs);
    if (!device.available) throw new ApiError(409, 'device_unavailable', 'The device is unreachable');

    const { applied, limitedBy } = lower({ auth, device, capability }, requested);
    const summary = {
      device: device.id,
      capability: capability.key,
      requested: command.value ?? null,
      applied,
      limitedBy,
      durationMs: durationMs ?? null,
    };
    this.#publish(attempt, auth, summary);
    const limit = this.#startDrive({ auth, device, capability, companions: [], isProgram: attempt.isProgram });
    try {
      const delivery = await device.submit(capability, applied, durationMs, limit);
      return { ...summary, limited: limitedBy !== null, delivery };
    } finally {
      this.#options.onSettled(device);
    }
  }

  /** Resolves once the pattern has begun. It plays until it ends, or until anything replaces it. */
  play(given: Auth, command: PlayCommand, origin?: ProgramOrigin): Promise<PlayResult> {
    const { device, capability } = command;
    return this.#attempt({ kind: 'pattern', given, device, capability, ...toRoad(origin) }, (attempt) => this.#play(attempt, command));
  }

  async #play(attempt: Attempt, command: PlayCommand): Promise<PlayResult> {
    // Whoever starts it, a pattern then goes on by itself.
    const isProgram = true;
    const { auth, device, capability } = this.#find(attempt.given, command, isProgram);
    this.#options.requireRunning();
    const playable = requirePlayable(capability);
    const pattern = requirePattern(playable, command.pattern, (key) => device.findCapability(key));
    const companions = Object.keys(pattern.points[0]!.with ?? {});
    for (const key of companions) requireDrivable({ auth, device, capability: device.findCapability(key)! }, isProgram);
    if (!device.available) throw new ApiError(409, 'device_unavailable', 'The device is unreachable');

    const { points, durationMs, loop } = pattern;
    let limitedBy: CeilingSource | null = null;
    const values = { first: 0, last: 0, lowest: Infinity, highest: -Infinity };
    for (const [index, { value, with: along = {} }] of points.entries()) {
      const lowered = lower({ auth, device, capability }, snap(playable, value));
      limitedBy ??= lowered.limitedBy;
      const applied = Number(lowered.applied);
      if (index === 0) values.first = applied;
      values.last = applied;
      values.lowest = Math.min(values.lowest, applied);
      values.highest = Math.max(values.highest, applied);
      for (const key of companions) {
        const companion = device.findCapability(key)!;
        if (isNumeric(companion)) {
          limitedBy ??= lower({ auth, device, capability: companion }, snap(companion, along[key]!)).limitedBy;
        }
      }
    }
    const played = { points: points.length, loop, ...(companions.length > 0 && { with: companions }) };
    const summary = { device: device.id, capability: capability.key, requested: null, applied: null };
    this.#publish(attempt, auth, { ...summary, limitedBy, durationMs, pattern: played }, values);
    const limit = this.#startDrive({ auth, device, capability, companions, isProgram });
    const delivery = await device.play(playable, pattern, limit);
    const limited = limitedBy !== null;
    return { device: device.id, capability: capability.key, limited, limitedBy, durationMs, loop, delivery };
  }

  /** Ends a pattern and goes to the safe value, if there is one. Does nothing when none plays. */
  endPattern(given: Auth, command: Omit<PlayCommand, 'pattern'>, origin?: ProgramOrigin): Promise<void> {
    const { device, capability } = command;
    return this.#attempt({ kind: 'pattern_end', given, device, capability, ...toRoad(origin) }, (attempt) => this.#endPattern(attempt, command));
  }

  async #endPattern(attempt: Attempt, command: Omit<PlayCommand, 'pattern'>): Promise<void> {
    const { auth, device, capability } = this.#find(attempt.given, command, attempt.isProgram);
    if (!device.isPlaying(capability.key)) return;
    this.#options.requireRunning();
    const value = capability.safeValue;
    const summary = { device: device.id, capability: capability.key, requested: value, applied: value };
    this.#publish(attempt, auth, { ...summary, limitedBy: null, durationMs: null });
    this.#startDrive({ auth, device, capability, companions: [], isProgram: attempt.isProgram });
    await device.endPattern(capability);
  }

  /** What someone would get of a value at the moment, and whose ceiling lowers it. */
  preview(
    auth: Auth,
    device: Device,
    capability: Capability,
    value: CapabilityValue,
  ): { applied: CapabilityValue; limitedBy: CeilingSource | null } {
    return lower({ auth, device, capability }, value);
  }

  /**
   * Ends what drives a capability and brings it to its safe value, for something that is over: in nobody's name,
   * so that it still happens once whoever asked for it is gone. As a general stop does, it leaves alone a lock
   * that someone chose to keep: `kept` then. What has no safe value is only no longer changed. Does nothing
   * during a general stop, which sees to it.
   */
  putBack(deviceId: string, key: string): 'returned' | 'kept' | 'no_safe_value' {
    const device = this.#options.devices.find(deviceId);
    const capability = device?.findCapability(key);
    if (!device || !capability) return 'returned';
    if (device.keptAtStop.includes(key)) return 'kept';
    try {
      this.#options.requireRunning();
    } catch {
      return 'returned';
    }
    this.#drives.delete(`${device.id} ${key}`);
    device.withdraw(capability).catch((error: unknown) => {
      this.#options.log.warn({ err: error, device: device.id, capability: key }, 'could not bring back to the safe value');
    });
    return capability.safeValue === null ? 'no_safe_value' : 'returned';
  }

  /** Also reads what the caller may do again: it may have changed since they were recognised. */
  #find(
    given: Auth,
    command: { device: string; capability: string },
    isProgram: boolean,
  ): { auth: Auth; device: Device; capability: Capability } {
    const auth = this.#options.accounts.renew(given);
    const device = this.#options.devices.get(command.device);
    const capability = device.findCapability(command.capability);
    if (!capability) throw new ApiError(404, 'unknown_capability', 'This device has no such capability');
    requireDrivable({ auth, device, capability }, isProgram);
    return { auth, device, capability };
  }

  /** Returns the limit of whoever drives, which follows what they may do for as long as it lasts. */
  #startDrive(drive: Drive): CallerLimit {
    this.#drives.set(`${drive.device.id} ${drive.capability.key}`, drive);
    return (capability, value) => lower({ auth: drive.auth, device: drive.device, capability }, value).applied;
  }

  /** Ends what a user no longer has the right to do, and lowers what they may only do less of. */
  #reviewDrives(userId: string): void {
    for (const [key, drive] of this.#drives) {
      const { device, capability, auth: before } = drive;
      if (this.#options.devices.find(device.id) !== device || !device.isUnderWay(capability.key)) {
        this.#drives.delete(key);
        continue;
      }
      if (before.user.id !== userId) continue;
      const auth = this.#options.accounts.tryRenew(before);
      if (auth) drive.auth = auth;
      if (auth && isStillAllowed(drive)) device.hastenPattern(capability.key);
      else {
        this.#drives.delete(key);
        this.#withdraw(device, capability, before);
      }
    }
  }

  /** A new sensitivity may put what someone was doing out of their reach. The new description already ended it. */
  #watchRedescription(device: Device): () => void {
    const underWay = [...this.#drives.values()].filter(
      (drive) => drive.device === device && device.isUnderWay(drive.capability.key),
    );
    return () => {
      for (const drive of underWay) {
        const capability = device.findCapability(drive.capability.key);
        if (capability && !isStillAllowed(drive)) this.#withdraw(device, capability, drive.auth);
      }
    };
  }

  #withdraw(device: Device, capability: Capability, { user, credential }: Auth): void {
    const { log } = this.#options;
    log.info({ device: device.id, capability: capability.key, user: user.id, credential }, 'no longer allowed: ended');
    device.withdraw(capability).catch((error: unknown) => {
      log.warn({ err: error, device: device.id, capability: capability.key }, 'could not end what is no longer allowed');
    });
  }

  async #attempt<T>(attempt: Attempt, work: (attempt: Attempt) => Promise<T>): Promise<T> {
    try {
      return await work(attempt);
    } catch (error) {
      const code = error instanceof ApiError ? error.code : 'internal_error';
      const { kind, given, device, capability, value = null, automation, accepted } = attempt;
      this.#tell((observer) => {
        if (accepted) observer.onFailed(accepted, code);
        else observer.onRefused({ kind, device, capability, requested: value, code, automation }, given);
      });
      throw error;
    }
  }

  /** Whoever observes must not prevent a command, least of all one that lowers a value. */
  #tell(tell: (observer: CommandObserver) => void): void {
    if (!this.#observer) return;
    try {
      tell(this.#observer);
    } catch (error) {
      this.#options.log.error({ err: error }, 'command observer failed');
    }
  }

  #publish(
    attempt: Attempt,
    auth: Auth,
    accepted: Omit<AcceptedCommand, 'at' | 'userId' | 'tokenId' | 'automation'>,
    values?: PatternValues,
  ): void {
    const { kind, automation: origin } = attempt;
    const command: AcceptedCommand = {
      at: Date.now(),
      userId: auth.user.id,
      tokenId: auth.credential.kind === 'token' ? auth.credential.id : null,
      ...accepted,
      ...(origin && { automation: origin }),
    };
    attempt.accepted = command;
    this.#tell((observer) => observer.onAccepted(command, { kind, auth, values }));
    for (const listener of this.#listeners) {
      try {
        listener(command);
      } catch (error) {
        // Whoever observes must not prevent a command, least of all one that lowers a value.
        this.#options.log.error({ err: error }, 'command listener failed');
      }
    }
  }
}

const toRoad = (origin: ProgramOrigin | undefined): Pick<Attempt, 'isProgram' | 'automation'> => ({
  isProgram: origin !== undefined,
  automation: origin === 'mcp' ? undefined : origin,
});

/** What this caller gets of a value, and whose ceiling lowered it. */
function lower(
  target: { auth: Auth; device: Device; capability: Capability },
  value: CapabilityValue,
): { applied: CapabilityValue; limitedBy: CeilingSource | null } {
  const { capability } = target;
  const ceiling = ceilingFor(target);
  if (!ceiling || !isNumeric(capability) || typeof value !== 'number') return { applied: value, limitedBy: null };
  const applied = applyCeiling(capability, value, ceiling.max);
  return { applied, limitedBy: applied === value ? null : ceiling.source };
}

function isStillAllowed({ auth, device, capability, companions, isProgram }: Drive): boolean {
  const refusalOf = isProgram ? programRefusalFor : refusalFor;
  return [capability.key, ...companions].every((key) => {
    const current = device.findCapability(key);
    return current !== undefined && refusalOf({ auth, device, capability: current }) === null;
  });
}
