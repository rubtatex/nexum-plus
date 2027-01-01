import { randomUUID } from 'node:crypto';
import type { CapabilityValue } from '@nexumplus/sdk';
import type { FastifyBaseLogger } from 'fastify';
import type { Auth } from '../access/accounts.ts';
import { programRefusalFor } from '../access/command-rights.ts';
import { ApiError } from '../api/errors.ts';
import { AUTOMATION_LIMITS as LIMITS } from '../api/limits.ts';
import type { Commands } from '../devices/commands.ts';
import { isSensitive } from '../devices/descriptor.ts';
import type { Device } from '../devices/device.ts';
import type { Pattern } from '../devices/pattern.ts';
import { isNumeric, restOf, snap } from '../devices/values.ts';
import type { DeviceRegistry } from '../devices/registry.ts';
import { checkAction, sourcesOf, toPattern, type CheckContext, type Uses } from './check.ts';
import { dependsOnTime, evaluate } from './conditions.ts';
import { isRange, isScript, parseDuration, parseTarget, type Action, type Condition, type RunnableContent } from './content.ts';
import type { LiveValues } from './live-values.ts';
import { ScriptProcess } from './script-process.ts';
import type { Shown, Timeline } from './timeline.ts';
import { validateAction } from './validate.ts';
import { walk, type Draws, type Step } from './walk.ts';

export type RunResult = 'completed' | 'stopped' | 'failed' | 'restarted' | 'general_stop' | 'server_stopping';

/** Who has a capability that the automation no longer writes to. */
export interface Holder {
  kind: 'user' | 'token' | 'automation';
  name: string;
}

export interface RunOptions {
  automation: string;
  content: RunnableContent;
  /** Where an action of it is for whoever wrote the automation: not the same once blueprints have given theirs. */
  placeOf: (path: string) => string;
  /** The line of the text where the script starts. */
  scriptLine: number;
  uses: Uses;
  timeline: Timeline;
  commands: Commands;
  devices: DeviceRegistry;
  live: LiveValues;
  log: FastifyBaseLogger;
  /** What the owner may do at the moment. Throws when they are gone. */
  owner: () => Auth;
  /** What a script asks for is checked as it comes. */
  check: () => CheckContext;
  /** What the run it replaces had set and that still holds. */
  inherited: ReadonlyMap<string, boolean>;
  startOther: (id: string) => void;
  stopOther: (id: string) => void;
  onEnd: (run: Run, result: RunResult, errorCode: string | null) => void;
}

/** Thrown inside a run that is over, so that nothing of it goes on. */
class Over extends Error {}
class Finished extends Error {
  readonly how: 'as_is' | 'safe';
  constructor(how: 'as_is' | 'safe') {
    super();
    this.how = how;
  }
}

interface Playing {
  pattern: Pattern;
  startedAt: number;
  isOptional: boolean;
}

type DeviceStep = { target: string; isOptional: boolean; lastsMs?: number | undefined };

/** One execution of an automation, from its start to its end. Rules and scripts act through the same few methods. */
export class Run {
  readonly id = randomUUID();
  readonly #options: RunOptions;
  /** What it set last and that is still so, for all it knows, and whether it could do without. */
  readonly #driven: Map<string, boolean>;
  readonly #taken = new Map<string, Holder>();
  /** Patterns that change other capabilities along. */
  readonly #playing = new Map<string, Playing>();
  /** What each lane shows as in progress. */
  readonly #shown = new Map<number, Shown>();
  readonly #end = new AbortController();
  /** Called when a value of a watched device changed. */
  readonly #wake = new Set<() => void>();
  #unwatch: () => void = () => {};
  #script: ScriptProcess | undefined;
  #tokens: number = LIMITS.actionsBurst;
  #tokensAt = performance.now();

  constructor(options: RunOptions) {
    this.#options = options;
    this.#driven = new Map(options.inherited);
  }

  get isScript(): boolean {
    return isScript(this.#options.content);
  }

  get driven(): ReadonlyMap<string, boolean> {
    return this.#driven;
  }

  isTaken(target: string): boolean {
    return this.#taken.has(target);
  }

  get #isOver(): boolean {
    return this.#end.signal.aborted;
  }

  start(): void {
    const { content, live, uses, timeline, scriptLine } = this.#options;
    this.#unwatch = live.watch(uses.watched, () => {
      for (const wake of [...this.#wake]) wake();
    });
    if (isScript(content)) {
      this.#script = new ScriptProcess({
        source: content.script,
        line: scriptLine,
        onCall: async (op, args, drawn) => {
          try {
            return await this.#call(op, args, drawn);
          } catch (error) {
            if (!(error instanceof ApiError || error instanceof Over)) this.#options.log.error({ err: error, op }, 'a call of a script failed');
            throw error;
          }
        },
        onEnd: (failure) => {
          if (failure) this.end('failed', { ...failure, place: failure.line === null ? null : `line ${failure.line}` });
          else this.end('completed');
        },
      });
      return;
    }
    void this.#follow(content.actions, '/actions', timeline.openLane()).then(
      () => this.end('completed'),
      (error: unknown) => this.#fail(error),
    );
  }

  /**
   * Nothing of it goes on afterwards. What it had set goes back to safety when it did not end by itself; a
   * general stop, or a server that stops, sees to that better than a run could.
   */
  end(result: RunResult, error?: { code: string; message: string; place: string | null }, isSafe = result === 'stopped' || result === 'failed'): void {
    if (this.#isOver) return;
    this.#end.abort();
    this.#script?.kill();
    this.#unwatch();
    for (const target of [...this.#driven.keys()]) {
      const isPlaying = result === 'restarted' && this.#isPlaying(target);
      if (isSafe || isPlaying) this.#putBack(target);
      if (isPlaying) this.#driven.delete(target);
    }
    if (error) this.#options.timeline.log('error', error.code, error.message);
    this.#options.timeline.end(result, error);
    this.#options.onEnd(this, result, error?.code ?? null);
  }

  // --- What happens around it

  /** Its own command was accepted. */
  noteDriven(targets: readonly string[]): void {
    for (const target of targets) this.#driven.set(target, this.#driven.get(target) ?? false);
  }

  /**
   * Someone else wrote to a capability: it no longer does, until given back. A person may do so beforehand;
   * another automation only takes what this one has already set. Returns whether something changed hands.
   */
  take(target: string, by: Holder): boolean {
    if (this.#isOver || !(by.kind === 'automation' ? this.#driven : this.#options.uses.drives).has(target)) return false;
    const { timeline } = this.#options;
    const isNew = !this.#taken.has(target);
    this.#driven.delete(target);
    this.#playing.delete(target);
    this.#taken.set(target, by);
    timeline.mark('taken', target, by);
    if (isNew) timeline.log('info', 'taken', `Taken by ${by.name}`, target);
    for (const [lane, shown] of this.#shown) if (shown.target === target) this.#show(lane, { ...shown, skipped: true });
    // Once the command that takes it is on its way.
    for (const playing of this.#playing.keys()) queueMicrotask(() => void this.#playWithout(playing, target));
    return true;
  }

  noteTook(target: string, from: string): void {
    if (this.#isOver) return;
    this.#options.timeline.mark('took', target, { kind: 'automation', name: from });
    this.#options.timeline.log('info', 'took', `Taken from ${from}`, target);
  }

  /** From the next action that writes to it. Returns false when it was not taken. */
  giveBack(target: string): boolean {
    if (this.#isOver || !this.#taken.delete(target)) return false;
    this.#options.timeline.mark('taken', target, undefined);
    this.#options.timeline.log('info', 'given_back', 'Given back', target);
    return true;
  }

  noteUnavailable(device: Device): void {
    const lost = [...this.#driven].filter(([target]) => parseTarget(target)!.device === device.id);
    if (this.#isOver || lost.length === 0) return;
    if (lost.some(([, isOptional]) => !isOptional)) {
      this.end('failed', { code: 'device_unavailable', message: `"${device.name}" became unreachable`, place: null });
      return;
    }
    for (const [target] of lost) this.#driven.delete(target);
    this.#options.timeline.log('warning', 'device_unavailable', `"${device.name}" became unreachable`);
  }

  /** Call when what the owner may do changed: what is already set may be out of their reach. */
  reviewOwner(): void {
    if (this.#isOver) return;
    try {
      const auth = this.#options.owner();
      for (const target of this.#driven.keys()) {
        const { device: id, key } = parseTarget(target)!;
        const capability = this.#options.devices.find(id)?.findCapability(key);
        const refusal = capability && programRefusalFor({ auth, device: { id }, capability });
        if (refusal) throw new ApiError(403, refusal, `Its owner may no longer drive "${target}"`);
      }
    } catch (error) {
      this.#fail(error);
    }
  }

  // --- Rules

  async #follow(actions: readonly Action[], path: string, lane: number): Promise<void> {
    const steps = walk(actions, path, this.#draws);
    let step = steps.next().value;
    while (step) {
      await this.#pace();
      if (step.type === 'decision') {
        step = steps.next(this.#isMet(step.condition)).value;
        continue;
      }
      const following = steps.next().value;
      this.#options.timeline.show(lane, 'next', following && this.#describe(following));
      this.#show(lane, { ...this.#describe(step), startedAt: new Date().toISOString() });
      try {
        await this.#perform(step, lane);
      } catch (error) {
        if (error instanceof ApiError && error.path === undefined) {
          const { statusCode, code, message, refusal } = error;
          throw new ApiError(statusCode, code, message, { path: this.#options.placeOf(step.path), ...(refusal && { refusal }) });
        }
        throw error;
      }
      step = following;
    }
    this.#closeLane(lane);
  }

  readonly #draws: Draws = {
    chance: () => Math.random(),
    duration: ({ between: [low, high] }) => {
      const [from, to] = [parseDuration(low)!, parseDuration(high)!];
      return from + Math.floor(Math.random() * (to - from + 1));
    },
    value: (target, { between: [low, high] }) => {
      const { device, key } = parseTarget(target)!;
      const capability = this.#options.devices.find(device)?.findCapability(key);
      if (!capability || !isNumeric(capability)) return low;
      // Only what the capability can have, so that what is shown is what is sent.
      const { min, step } = capability;
      const first = Math.ceil((low - min) / step - 1e-9);
      const last = Math.floor((high - min) / step + 1e-9);
      return last < first ? snap(capability, low) : snap(capability, min + (first + Math.floor(Math.random() * (last - first + 1))) * step);
    },
  };

  #describe(step: Step): Shown {
    const { pass, passes } = step;
    const path = this.#options.placeOf(step.path);
    if (step.type === 'decision') return { kind: 'decision', path, pass, passes };
    const { action, drawn } = step;
    const durationMs = durationOf(action, drawn);
    const { note } = action;
    const base = { path, pass, passes, note, durationMs, ...(Object.keys(drawn).length > 0 && { drawn: true }) };
    const target = targetOf(action);
    const skipped = target !== undefined && this.#taken.has(target) ? true : undefined;
    if ('set' in action) {
      const value = drawn.to ?? (action.to as Exclude<CapabilityValue, null>);
      return { ...base, kind: 'set', target, value, applied: this.#foresee(action.set, value), skipped };
    }
    if ('start_automation' in action) return { ...base, kind: 'start_automation', target: action.start_automation };
    if ('stop_automation' in action) return { ...base, kind: 'stop_automation', target: action.stop_automation };
    if ('finish' in action) return { ...base, kind: 'finish', value: action.finish };
    return { ...base, kind: kindOf(action), target, skipped };
  }

  /** What the device would get of a value, given everyone's limits at the moment. */
  #foresee(target: string, value: CapabilityValue): CapabilityValue {
    const { device: id, key } = parseTarget(target)!;
    const device = this.#options.devices.find(id);
    const capability = device?.findCapability(key);
    if (!device || !capability) return value;
    try {
      const snapped = isNumeric(capability) && typeof value === 'number' ? snap(capability, value) : value;
      return this.#options.commands.preview(this.#options.owner(), device, capability, snapped).applied;
    } catch {
      return value;
    }
  }

  // --- Actions

  /** Resolves with what a script gets of it. */
  async #perform({ action, drawn, path }: { action: Action; drawn: Record<string, number>; path: string }, lane: number): Promise<unknown> {
    const { commands, owner, timeline } = this.#options;
    const durationMs = durationOf(action, drawn);
    const isOptional = 'optional' in action && action.optional === true;
    const target = targetOf(action);
    const { device, key: capability } = (target !== undefined && parseTarget(target)) || { device: '', key: '' };
    const origin = { id: this.#options.automation, run: this.id };

    if ('set' in action) {
      const value = drawn.to ?? (action.to as Exclude<CapabilityValue, null>);
      return this.#drive({ target: action.set, isOptional, lastsMs: durationMs }, lane, async () => {
        const from = durationMs === undefined ? undefined : this.#levelOf(action.set);
        if (durationMs === undefined || from === undefined || typeof value !== 'number') {
          const { applied } = await commands.execute(owner(), { device, capability, value }, origin);
          return { applied };
        }
        const pattern = { points: [{ atMs: 0, value: from }, { atMs: durationMs, value }] };
        await commands.play(owner(), { device, capability, pattern }, origin);
        return { applied: this.#foresee(action.set, value) };
      });
    }
    if ('act' in action) {
      return this.#drive({ target: action.act, isOptional, lastsMs: durationMs }, lane, async () => {
        await commands.execute(owner(), { device, capability, ...(durationMs !== undefined && { durationMs }) }, origin);
        return { applied: null };
      });
    }
    if ('play' in action) {
      const pattern = this.#withoutTaken(device, toPattern(action));
      const isPlayed = await this.#drive({ target: action.play, isOptional, lastsMs: durationMs }, lane, async () => {
        this.#playing.set(action.play, { pattern, startedAt: performance.now(), isOptional });
        const { limited } = await commands.play(owner(), { device, capability, pattern }, origin);
        return { limited };
      });
      // A loop that was given a time ends with it.
      if (action.loop && durationMs !== undefined && !this.#taken.has(action.play) && this.#isPlaying(action.play)) {
        await this.#drive({ target: action.play, isOptional }, lane, async () => commands.endPattern(owner(), { device, capability }, origin));
      }
      return isPlayed;
    }
    if ('end_pattern' in action) {
      return this.#drive({ target: action.end_pattern, isOptional }, lane, async () => commands.endPattern(owner(), { device, capability }, origin));
    }
    if ('wait' in action) return this.#sleep(durationMs!);
    if ('wait_until' in action) return this.#until(action.wait_until, durationMs);
    if ('together' in action) {
      const branches = action.together.map(({ actions }, index) => {
        return this.#follow(actions, `${path}/together/${index}/actions`, timeline.openLane());
      });
      return Promise.all(branches);
    }
    if ('finish' in action) throw new Finished(action.finish);
    // Another automation that will not start, or cannot be stopped, is no reason to give up this one.
    const [other, work] =
      'start_automation' in action ? [action.start_automation, this.#options.startOther] : 'stop_automation' in action ? [action.stop_automation, this.#options.stopOther] : [];
    try {
      if (other !== undefined) work!(other);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      timeline.log('warning', error.code, error.message, other);
    }
    return null;
  }

  /**
   * Everything that writes to a device goes through here. What was taken is left alone, for as long as it would
   * have lasted: the rest of the automation keeps its rhythm.
   */
  async #drive({ target, isOptional, lastsMs }: DeviceStep, lane: number, send: () => Promise<unknown>): Promise<unknown> {
    const { timeline } = this.#options;
    let result: unknown = { applied: null };
    if (this.#taken.has(target)) this.#showSkipped(lane);
    else {
      const wasDriven = this.#driven.has(target);
      try {
        // Read when the command is accepted, which happens before anything waits.
        this.#driven.set(target, isOptional);
        this.#playing.delete(target);
        result = await send();
      } catch (error) {
        this.#requireRunning();
        if (!wasDriven && isRefusedEarly(error)) this.#driven.delete(target);
        if (!isOptional || !(error instanceof ApiError)) throw error;
        timeline.log('warning', error.code, error.message, target);
        this.#showSkipped(lane);
      }
    }
    this.#requireRunning();
    if (lastsMs !== undefined) await this.#sleep(lastsMs);
    return result;
  }

  /** What it changes along was taken: it goes on, from where it was, without it. */
  async #playWithout(target: string, companion: string): Promise<void> {
    const playing = this.#playing.get(target);
    const { device, key } = parseTarget(target)!;
    const taken = parseTarget(companion)!;
    if (this.#isOver || !playing || taken.device !== device || !(taken.key in (playing.pattern.points[0]?.with ?? {}))) return;
    if (!this.#isPlaying(target)) return;
    const pattern = this.#withoutTaken(device, remainderOf(playing.pattern, performance.now() - playing.startedAt));
    this.#playing.set(target, { ...playing, pattern, startedAt: performance.now() });
    try {
      await this.#options.commands.play(this.#options.owner(), { device, capability: key, pattern }, { id: this.#options.automation, run: this.id });
    } catch (error) {
      if (!playing.isOptional) this.#fail(error);
    }
  }

  #withoutTaken(device: string, pattern: Pattern): Pattern {
    const points = pattern.points.map(({ with: along = {}, ...point }) => {
      const kept = Object.entries(along).filter(([key]) => !this.#taken.has(`${device}.${key}`));
      return { ...point, ...(kept.length > 0 && { with: Object.fromEntries(kept) }) };
    });
    return { ...pattern, points };
  }

  /** Where a change over time starts. Undefined for what does not change little by little. */
  #levelOf(target: string): number | undefined {
    const { device: id, key } = parseTarget(target)!;
    const capability = this.#options.devices.find(id)?.findCapability(key);
    if (!capability || !isNumeric(capability)) return undefined;
    const current = this.#options.live.read(id, `capability.${key}`);
    if (typeof current === 'number') return Math.min(Math.max(current, capability.min), capability.max);
    return typeof capability.safeValue === 'number' ? capability.safeValue : restOf(capability);
  }

  #isPlaying(target: string): boolean {
    const { device, key } = parseTarget(target)!;
    return this.#options.devices.find(device)?.isPlaying(key) ?? false;
  }

  #putBack(target: string): void {
    const { device, key } = parseTarget(target)!;
    const outcome = this.#options.commands.putBack(device, key);
    const sensitivity = this.#options.devices.find(device)?.findCapability(key)?.sensitivity;
    const { timeline } = this.#options;
    if (outcome === 'kept') timeline.log('warning', 'lock_kept', 'Left as it is, as at a general stop', target);
    else if (outcome === 'no_safe_value' && sensitivity && isSensitive(sensitivity)) {
      timeline.log('warning', 'no_safe_value', 'It has no safe value: left as it is', target);
    }
  }

  // --- Scripts

  async #call(op: unknown, given: unknown, drawn: unknown): Promise<unknown> {
    await this.#pace();
    const { timeline, live, uses, content } = this.#options;
    if (Array.isArray(drawn)) timeline.drew(drawn.filter((value) => typeof value === 'number').slice(0, 16));
    const args = isObject(given) ? given : {};
    switch (op) {
      case 'log':
        timeline.log('info', 'script', String(args.text));
        return null;
      case 'announce': {
        const { next } = args;
        if (next !== null && (typeof next !== 'string' || next.length > LIMITS.noteLength)) {
          throw invalidCall(`announce() takes a text of ${LIMITS.noteLength} characters at most, or null`);
        }
        timeline.show(1, 'next', next === null ? undefined : { kind: 'announced', note: next });
        return null;
      }
      case 'finish':
        if (args.how !== 'as_is' && args.how !== 'safe') throw invalidCall("finish() takes 'as_is' or 'safe'");
        this.#fail(new Finished(args.how));
        return null;
      case 'capability':
      case 'attribute': {
        const target = parseTarget(args.target);
        if (!target || !isScript(content)) throw invalidCall(`${op}() takes a device and a key: "box.level"`);
        this.#requireDeclared(`${op} ${target.device}.${target.key}`);
        return live.read(target.device, `${op}.${target.key}`);
      }
      case 'isAvailable':
        if (typeof args.device !== 'string' || !uses.watched.has(args.device)) throw notDeclared(String(args.device));
        return live.read(args.device, 'available') === true;
    }

    const action = toAction(op, args);
    const [mistake] = validateAction(action);
    if (mistake) throw invalidCall(`${String(op)}: ${mistake.message}${mistake.path && ` (${mistake.path.slice(1)})`}`);
    const sound = action as unknown as Action;
    const target = targetOf(sound);
    if (target !== undefined && !uses.drives.has(target)) throw notDeclared(target);
    if ('wait_until' in sound) {
      for (const { device, source } of sourcesOf(sound.wait_until)) {
        if (source !== undefined) this.#requireDeclared(source);
        else if (!uses.watched.has(device)) throw notDeclared(device);
      }
    }
    const checked = checkAction(sound, this.#options.check());
    const undeclared = [...checked.drives.keys()].find((driven) => !uses.drives.has(driven));
    if (undeclared !== undefined) throw notDeclared(undeclared);
    const refused = checked.findings.find(({ severity }) => severity === 'error');
    if (refused) throw new ApiError(400, refused.code, refused.message);

    const lane = timeline.openLane();
    this.#show(lane, { ...this.#describe({ type: 'action', action: sound, drawn: {}, path: '' }), path: undefined, startedAt: new Date().toISOString() });
    try {
      return await this.#perform({ action: sound, drawn: {}, path: '' }, lane);
    } finally {
      this.#closeLane(lane);
    }
  }

  /** `source`: `capability box.level`. What it may drive, it may read. */
  #requireDeclared(source: string): void {
    const { content } = this.#options;
    const [kind, target] = source.split(' ') as ['capability' | 'attribute', string];
    if (!isScript(content)) return;
    const { drives = [], capabilities = [], attributes = [] } = content.uses;
    if (!(kind === 'attribute' ? attributes : [...drives, ...capabilities]).includes(target)) throw notDeclared(target);
  }

  // ---

  #fail(error: unknown): void {
    if (this.#isOver || error instanceof Over) return;
    if (error instanceof Finished) {
      this.end('completed', undefined, error.how === 'safe');
      return;
    }
    if (error instanceof ApiError) {
      this.end('failed', { code: error.code, message: error.message, place: error.path ?? null });
      return;
    }
    this.#options.log.error({ err: error, automation: this.#options.automation }, 'automation failed');
    this.end('failed', { code: 'internal_error', message: 'Internal error', place: null });
  }

  #isMet(condition: Condition): boolean {
    return evaluate(condition, { read: this.#options.live.read, now: () => new Date() }) === true;
  }

  /** Resolves with false when it was not met in time. */
  #until(condition: Condition, atMostMs: number | undefined): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const timers: NodeJS.Timeout[] = [];
      const settle = (work: () => void) => {
        for (const timer of timers) clearInterval(timer);
        this.#wake.delete(check);
        this.#end.signal.removeEventListener('abort', cancel);
        work();
      };
      const check = () => {
        if (this.#isMet(condition)) settle(() => resolve(true));
      };
      const cancel = () => settle(() => reject(new Over()));
      this.#end.signal.addEventListener('abort', cancel);
      this.#wake.add(check);
      if (dependsOnTime(condition)) timers.push(setInterval(check, 1_000));
      if (atMostMs !== undefined) timers.push(setTimeout(() => settle(() => resolve(false)), atMostMs));
      check();
    });
  }

  /** What makes an endless loop without a wait harmless: beyond a burst, actions come one after the other. */
  async #pace(): Promise<void> {
    this.#requireRunning();
    const now = performance.now();
    const perMs = LIMITS.actionsPerSecond / 1_000;
    this.#tokens = Math.min(LIMITS.actionsBurst, this.#tokens + (now - this.#tokensAt) * perMs) - 1;
    this.#tokensAt = now;
    if (this.#tokens < 0) await this.#sleep(-this.#tokens / perMs);
  }

  #sleep(ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const { signal } = this.#end;
      const cancel = () => {
        clearTimeout(timer);
        reject(new Over());
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', cancel);
        resolve();
      }, ms);
      if (signal.aborted) cancel();
      else signal.addEventListener('abort', cancel);
    });
  }

  #requireRunning(): void {
    if (this.#isOver) throw new Over();
  }

  #show(lane: number, shown: Shown): void {
    if (this.#isOver) return;
    this.#shown.set(lane, shown);
    this.#options.timeline.show(lane, 'now', shown);
  }

  #showSkipped(lane: number): void {
    const shown = this.#shown.get(lane);
    if (shown) this.#show(lane, { ...shown, skipped: true });
  }

  /** The timeline may belong to another run by then. */
  #closeLane(lane: number): void {
    if (this.#isOver) return;
    this.#shown.delete(lane);
    this.#options.timeline.closeLane(lane);
  }
}

/** A device that answers late may have done it all the same. */
function isRefusedEarly(error: unknown): boolean {
  return error instanceof ApiError && error.code !== 'delivery_timeout';
}

const KINDS = ['set', 'act', 'play', 'end_pattern', 'wait', 'wait_until', 'together', 'start_automation', 'stop_automation', 'finish'];
const kindOf = (action: Action): string => KINDS.find((kind) => kind in action) ?? 'unknown';

function targetOf(action: Action): string | undefined {
  if ('set' in action) return action.set;
  if ('act' in action) return action.act;
  if ('play' in action) return action.play;
  return 'end_pattern' in action ? action.end_pattern : undefined;
}

/** How long it lasts, when known: at most, for one that waits for something. */
function durationOf(action: Action, drawn: Record<string, number>): number | undefined {
  const [key, value] =
    'over' in action ? ['over', action.over] : 'for' in action ? ['for', action.for] : 'wait' in action ? ['wait', action.wait] : 'at_most' in action ? ['at_most', action.at_most] : [];
  if (key !== undefined) return drawn[key] ?? (isRange(value) ? undefined : parseDuration(value));
  if (!('play' in action) || action.loop) return undefined;
  return parseDuration(action.lasts ?? action.points.at(-1)!.at);
}

/** What is left of a pattern after some time. A loop starts again. */
export function remainderOf(pattern: Pattern, elapsedMs: number): Pattern {
  const { points, loop, interpolation } = pattern;
  const durationMs = pattern.durationMs ?? points.at(-1)!.atMs;
  const at = Math.round(elapsedMs);
  if (loop || at <= 0 || durationMs - at < 20) return pattern;
  const next = points.find(({ atMs }) => atMs > at);
  const last = points.findLast(({ atMs }) => atMs <= at) ?? points[0]!;
  const share = next && interpolation !== 'step' && next.atMs > last.atMs ? Math.max(0, (at - last.atMs) / (next.atMs - last.atMs)) : 0;
  const start = { ...last, atMs: 0, value: next ? last.value + (next.value - last.value) * share : last.value };
  return {
    ...pattern,
    durationMs: durationMs - at,
    points: [start, ...points.filter(({ atMs }) => atMs > at).map((point) => ({ ...point, atMs: point.atMs - at }))],
  };
}

/** What a script asks for, as the action it stands for. Durations may be in milliseconds, as `random` gives them. */
function toAction(op: unknown, args: Record<string, unknown>): Record<string, unknown> {
  const { note, optional, over, for: lasting, atMost, ...unknown } = isObject(args.options) ? args.options : {};
  const [stray] = Object.keys(unknown);
  if (stray !== undefined) throw invalidCall(`${String(op)}: unknown option "${stray.slice(0, 64)}"`);
  if (args.options !== undefined && !isObject(args.options)) throw invalidCall(`${String(op)}: options go in an object`);
  const options = withoutAbsent({ note, optional, over: toDuration(over), for: toDuration(lasting), at_most: toDuration(atMost) });
  switch (op) {
    case 'wait':
      return { wait: toDuration(args.duration), ...options };
    case 'waitUntil':
      return { wait_until: args.condition, ...options };
    case 'set':
      return { set: args.target, to: args.value, ...options };
    case 'act':
      return { act: args.target, ...options };
    case 'endPattern':
      return { end_pattern: args.target, ...options };
    case 'play': {
      if (!isObject(args.pattern)) throw invalidCall('play: a pattern has points');
      const { points, lasts, ...rest } = args.pattern;
      const timed = Array.isArray(points) ? points.map((point: unknown) => (isObject(point) ? { ...point, at: toDuration(point.at) } : point)) : points;
      return { play: args.target, points: timed, ...withoutAbsent({ lasts: toDuration(lasts) }), ...rest, ...options };
    }
    default:
      throw invalidCall('No such function');
  }
}

const toDuration = (value: unknown) => (typeof value === 'number' && value >= 0 && Number.isFinite(value) ? `${Math.round(value)}ms` : value);
const withoutAbsent = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const invalidCall = (message: string) => new ApiError(400, 'invalid_call', message);
const notDeclared = (target: string) => new ApiError(403, 'not_declared', `"${target.slice(0, 160)}" is not in what the script declares under "uses"`);
