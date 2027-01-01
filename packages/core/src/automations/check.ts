import type { Attribute, Capability } from '@nexumplus/sdk';
import type { Auth } from '../access/accounts.ts';
import { ceilingFor, programRefusalFor } from '../access/command-rights.ts';
import { ApiError } from '../api/errors.ts';
import { AUTOMATION_LIMITS as LIMITS } from '../api/limits.ts';
import type { KnownDevice } from '../devices/known.ts';
import type { Device } from '../devices/device.ts';
import { requirePattern, requirePlayable, type Pattern } from '../devices/pattern.ts';
import { isNumeric, requireDuration, requireValue } from '../devices/values.ts';
import { isRange, isScript, parseDuration, parseTarget, startsByItself, type Action, type Condition, type RunnableContent, type Trigger } from './content.ts';
import type { Finding } from './validate.ts';

/** A capability an automation may write to. */
export interface DriveUse {
  device: string;
  capability: string;
  critical: boolean;
  /** Whether it may bring it anywhere else than to its safe value. Always so for a script: nobody can tell. */
  leavesSafe: boolean;
}

export interface Uses {
  /** By `<device>.<capability>`. */
  drives: Map<string, DriveUse>;
  /** Devices whose values it looks at. */
  watched: Set<string>;
}

export interface CheckContext {
  /** Even one that is hidden with its integration. */
  known: (device: string) => KnownDevice | undefined;
  find: (device: string) => Device | undefined;
  /** Whose rights it will have. Undefined when nobody's: rights are then left out. */
  auth: Auth | undefined;
  hasAutomation: (id: string) => boolean;
  /** Absent for one that does not exist yet. */
  self?: string | undefined;
}

export interface Checked extends Uses {
  findings: Finding[];
}

/** Checks a content whose shape is right against the devices, and against what its owner may drive. */
export function checkContent(content: RunnableContent, context: CheckContext): Checked {
  const checker = new Checker(context);
  checker.content(content);
  return checker.result;
}

/** The critical capabilities it moves away from their safe value without its author having accepted that nobody confirms. */
export function needingPerson({ allow_critical_unattended: accepted = false }: Pick<RunnableContent, 'allow_critical_unattended'>, { drives }: Uses): string[] {
  if (accepted === true) return [];
  const isAccepted = (target: string) => accepted !== false && accepted.includes(target);
  return [...drives].flatMap(([target, { critical, leavesSafe }]) => (critical && leavesSafe && !isAccepted(target) ? [target] : []));
}

/** One action, as a script asks for it. */
export function checkAction(action: Action, context: CheckContext): Checked {
  const checker = new Checker(context);
  checker.action(action, '');
  return checker.result;
}

/** Every device whose values a condition looks at, and which ones, as `capability box.level`. */
export function* sourcesOf(condition: Condition): Generator<{ device: string; source?: string }> {
  if ('all' in condition) for (const inner of condition.all) yield* sourcesOf(inner);
  else if ('any' in condition) for (const inner of condition.any) yield* sourcesOf(inner);
  else if ('not' in condition) yield* sourcesOf(condition.not);
  else if ('device' in condition) yield { device: condition.device };
  else if ('capability' in condition) yield { device: parseTarget(condition.capability)!.device, source: `capability ${condition.capability}` };
  else if ('attribute' in condition) yield { device: parseTarget(condition.attribute)!.device, source: `attribute ${condition.attribute}` };
}

/** The pattern of a `play`, as the devices take it. */
export function toPattern({ points, lasts, loop, interpolation }: Extract<Action, { play: string }>): Pattern {
  return {
    points: points.map(({ at, value, with: along }) => ({ atMs: parseDuration(at)!, value, ...(along && { with: along }) })),
    ...(lasts !== undefined && { durationMs: parseDuration(lasts)! }),
    ...(loop !== undefined && { loop }),
    ...(interpolation !== undefined && { interpolation }),
  };
}

class Checker {
  readonly result: Checked = { findings: [], drives: new Map(), watched: new Set() };
  readonly #context: CheckContext;

  constructor(context: CheckContext) {
    this.#context = context;
  }

  content(content: RunnableContent): void {
    const { triggers = [], conditions = [] } = content;
    for (const [index, trigger] of triggers.entries()) this.#trigger(trigger, `/triggers/${index}`);
    for (const [index, condition] of conditions.entries()) this.condition(condition, `/conditions/${index}`);
    if (isScript(content)) {
      const { drives = [], capabilities = [], attributes = [] } = content.uses;
      for (const [index, target] of drives.entries()) this.#drive(target, `/uses/drives/${index}`, () => true);
      for (const [index, target] of capabilities.entries()) this.#capability(target, `/uses/capabilities/${index}`);
      for (const [index, target] of attributes.entries()) this.#attribute(target, `/uses/attributes/${index}`);
      for (const target of [...drives, ...capabilities, ...attributes]) this.result.watched.add(parseTarget(target)!.device);
    } else {
      this.#actions(content.actions, '/actions');
      const lanes = lanesOf(content.actions);
      if (lanes > 2 * LIMITS.branches) this.#fail('/actions', 'too_many', `At most ${2 * LIMITS.branches} branches run at once: this makes ${lanes}`);
    }
    const critical = needingPerson(content, this.result);
    if (critical.length > 0 && startsByItself(content)) {
      const message = `It moves something critical away from its safe value (${critical.join(', ')}) and can start by itself: accept with "allow_critical_unattended" that nobody confirms`;
      this.#fail('/triggers', 'critical_unattended', message);
    }
  }

  #actions(actions: readonly Action[], path: string): void {
    for (const [index, action] of actions.entries()) this.action(action, `${path}/${index}`);
  }

  action(action: Action, path: string): void {
    if ('set' in action) this.#set(action, path);
    else if ('act' in action) {
      this.#drive(action.act, `${path}/act`, () => true, (capability) => {
        if (capability.kind !== 'action') this.#fail(`${path}/act`, 'invalid_value', `"${capability.key}" has a value: use "set"`);
        else for (const ms of boundsOf(action.for)) this.#try(`${path}/for`, () => requireDuration(capability, ms));
      });
    } else if ('play' in action) this.#play(action, path);
    else if ('end_pattern' in action) {
      this.#drive(action.end_pattern, `${path}/end_pattern`, () => false, (capability) => {
        this.#try(`${path}/end_pattern`, () => requirePlayable(capability));
      });
    } else if ('wait_until' in action) this.condition(action.wait_until, `${path}/wait_until`);
    else if ('repeat' in action) {
      if (action.until) this.condition(action.until, `${path}/until`);
      this.#actions(action.actions, `${path}/actions`);
    } else if ('choose' in action) {
      for (const [index, branch] of action.choose.entries()) {
        this.condition(branch.if, `${path}/choose/${index}/if`);
        this.#actions(branch.actions, `${path}/choose/${index}/actions`);
      }
      if (action.else) this.#actions(action.else, `${path}/else`);
    } else if ('pick' in action) {
      for (const [index, branch] of action.pick.entries()) this.#actions(branch.actions, `${path}/pick/${index}/actions`);
    } else if ('together' in action) {
      for (const [index, branch] of action.together.entries()) this.#actions(branch.actions, `${path}/together/${index}/actions`);
    } else if ('start_automation' in action) this.#automation(action.start_automation, `${path}/start_automation`);
    else if ('stop_automation' in action) this.#automation(action.stop_automation, `${path}/stop_automation`);
    // Never skipped in silence: whoever asks must have put its actions in its place.
    else if ('blueprint' in action) this.#fail(`${path}/blueprint`, 'invalid_value', 'A blueprint cannot be used here');
  }

  #set({ set: target, to, over }: Extract<Action, { set: string }>, path: string): void {
    const leavesSafe = ({ safeValue }: Capability) => isRange(to) || safeValue === null || to !== safeValue;
    this.#drive(target, `${path}/set`, leavesSafe, (capability, device) => {
      if (capability.kind === 'action') {
        this.#fail(`${path}/set`, 'invalid_value', `"${capability.key}" has no value: use "act"`);
        return;
      }
      if (isRange(to) && !isNumeric(capability)) {
        this.#fail(`${path}/to`, 'invalid_value', `Only numbers are drawn, and "${capability.key}" is a ${capability.kind}`);
        return;
      }
      for (const value of isRange<number>(to) ? to.between : [to]) {
        this.#try(`${path}/to`, () => requireValue(capability, value));
        const ceiling = this.#context.auth && device && ceilingFor({ auth: this.#context.auth, device, capability });
        if (ceiling && typeof value === 'number' && (value > ceiling.max || (value < 0 && -value > ceiling.max))) {
          const whose = ceiling.source === 'device' ? 'the limit of the device' : `the ceiling of the ${ceiling.source}`;
          this.#warn(`${path}/to`, 'limited', `${value} is beyond ${whose}: it will get ${ceiling.max}`);
        }
      }
      if (over !== undefined) this.#try(`${path}/over`, () => requirePlayable(capability));
    });
  }

  #play(action: Extract<Action, { play: string }>, path: string): void {
    const { points } = action;
    const leavesSafe = ({ safeValue }: Capability) => points.some(({ value }) => value !== safeValue);
    this.#drive(action.play, `${path}/play`, leavesSafe, (capability) => {
      const { device: id } = parseTarget(action.play)!;
      const find = (key: string) => this.#context.known(id)?.descriptor.capabilities.find((candidate) => candidate.key === key);
      this.#try(`${path}/points`, () => requirePattern(requirePlayable(capability), toPattern(action), find));
      for (const key of Object.keys(points[0]?.with ?? {})) {
        const leaves = ({ safeValue }: Capability) => points.some((point) => point.with?.[key] !== safeValue);
        if (find(key)) this.#drive(`${id}.${key}`, `${path}/points`, leaves);
      }
    });
  }

  condition(condition: Condition, path: string): void {
    if ('all' in condition) for (const [index, inner] of condition.all.entries()) this.condition(inner, `${path}/all/${index}`);
    else if ('any' in condition) for (const [index, inner] of condition.any.entries()) this.condition(inner, `${path}/any/${index}`);
    else if ('not' in condition) this.condition(condition.not, `${path}/not`);
    else if ('device' in condition) this.#device(condition.device, `${path}/device`);
    else if ('capability' in condition || 'attribute' in condition) this.#source(condition, path);
  }

  #trigger(trigger: Trigger, path: string): void {
    if ('automation' in trigger) this.#automation(trigger.automation, `${path}/automation`);
    else if ('device' in trigger) this.#device(trigger.device, `${path}/device`);
    else if (!('time' in trigger || 'button' in trigger)) this.#source(trigger, path);
  }

  /** What a condition or a trigger looks at, and whether it can ever have what is wanted. */
  #source(source: ({ capability: string } | { attribute: string }) & { is?: unknown; above?: number; below?: number }, path: string): void {
    const kind = 'capability' in source ? 'capability' : 'attribute';
    const found = 'capability' in source ? this.#capability(source.capability, `${path}/capability`) : this.#attribute(source.attribute, `${path}/attribute`);
    if (!found) return;
    if (found.kind === 'action') {
      this.#fail(`${path}/${kind}`, 'invalid_value', `"${found.key}" has no value to look at`);
      return;
    }
    const type = found.kind === 'toggle' || found.kind === 'boolean' ? 'boolean' : found.kind === 'choice' || found.kind === 'text' ? 'string' : 'number';
    if ((source.above !== undefined || source.below !== undefined) && type !== 'number') {
      this.#fail(path, 'invalid_value', `"${found.key}" is no number: use "is"`);
    }
    if (source.is === undefined) return;
    if (typeof source.is !== type) this.#fail(`${path}/is`, 'invalid_value', `"${found.key}" is a ${found.kind}`);
    else if (found.kind === 'choice' && !found.options.some(({ value }) => value === source.is)) {
      this.#fail(`${path}/is`, 'invalid_value', `"${found.key}" is one of ${found.options.map(({ value }) => value).join(', ')}`);
    }
  }

  #drive(
    target: string,
    path: string,
    leavesSafe: (capability: Capability) => boolean,
    then?: (capability: Capability, device: Device | undefined) => void,
  ): void {
    const capability = this.#capability(target, path, false);
    if (!capability) return;
    const { device } = parseTarget(target)!;
    const refusal = programRefusalFor({ auth: this.#context.auth, device: { id: device }, capability });
    if (refusal) this.#fail(path, refusal, refusal === 'person_only' ? `Only a person may use "${target}"` : `Its owner may not drive "${target}"`);
    const { drives } = this.result;
    drives.set(target, {
      device,
      capability: capability.key,
      critical: capability.sensitivity === 'critical',
      leavesSafe: leavesSafe(capability) || (drives.get(target)?.leavesSafe ?? false),
    });
    then?.(capability, this.#context.find(device));
  }

  #capability(target: string, path: string, isWatched = true): Capability | undefined {
    const { device, key } = parseTarget(target)!;
    const known = this.#device(device, path, isWatched);
    const capability = known?.descriptor.capabilities.find((candidate) => candidate.key === key);
    if (known && !capability) this.#fail(path, 'unknown_capability', `"${device}" has no capability "${key}"`);
    return capability;
  }

  #attribute(target: string, path: string): Attribute | undefined {
    const { device, key } = parseTarget(target)!;
    const known = this.#device(device, path);
    const attribute = known?.descriptor.attributes.find((candidate) => candidate.key === key);
    if (known && !attribute) this.#fail(path, 'unknown_attribute', `"${device}" has no attribute "${key}"`);
    return attribute;
  }

  #device(id: string, path: string, isWatched = true): KnownDevice | undefined {
    const known = this.#context.known(id);
    if (!known) this.#fail(path, 'unknown_device', `No such device: ${id}`);
    else if (!this.#context.find(id)) this.#warn(path, 'device_hidden', `The integration of "${id}" is disabled`);
    if (isWatched) this.result.watched.add(id);
    return known;
  }

  #automation(id: string, path: string): void {
    // One that waits for its own end could never be stopped.
    if (id === this.#context.self) this.#fail(path, 'invalid_value', 'It cannot name itself');
    else if (!this.#context.hasAutomation(id)) this.#fail(path, 'unknown_automation', `No such automation: ${id}`);
  }

  #try(path: string, work: () => unknown): void {
    try {
      work();
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      this.#fail(path, error.code, error.message);
    }
  }

  #fail(path: string, code: string, message: string): void {
    this.#add({ severity: 'error', code, message, path });
  }

  #warn(path: string, code: string, message: string): void {
    this.#add({ severity: 'warning', code, message, path });
  }

  #add(finding: Finding): void {
    const { findings } = this.result;
    if (findings.length < 50 && !findings.some(({ code, path }) => code === finding.code && path === finding.path)) findings.push(finding);
  }
}

/** One value, or both ends. */
function boundsOf(value: string | { between: [string, string] } | undefined): number[] {
  if (value === undefined) return [];
  return (isRange<string>(value) ? value.between : [value]).map((text) => parseDuration(text)!);
}

/** How many branches may run at once, the one that waits for the others included. */
function lanesOf(actions: readonly Action[]): number {
  return Math.max(
    1,
    ...actions.map((action) => {
      if ('together' in action) return 1 + action.together.reduce((sum, branch) => sum + lanesOf(branch.actions), 0);
      if ('repeat' in action) return lanesOf(action.actions);
      if ('pick' in action) return Math.max(...action.pick.map((branch) => lanesOf(branch.actions)));
      if ('choose' in action) return Math.max(...[...action.choose.map((branch) => branch.actions), action.else ?? []].map(lanesOf));
      return 1;
    }),
  );
}
