import { createHash } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Accounts, Auth } from '../access/accounts.ts';
import { intersect, isWithin } from '../access/restrictions.ts';
import { ApiError, type Problem } from '../api/errors.ts';
import { AUTOMATION_LIMITS as LIMITS } from '../api/limits.ts';
import type { Automation, AutomationCheck, AutomationDetails } from '../api/types.ts';
import { checkChosen, expand, type Expanded, type FindBlueprint } from '../blueprints/expand.ts';
import type { AcceptedCommand, Commands } from '../devices/commands.ts';
import { firstFreeId, toReadableId } from '../devices/ids.ts';
import { findKnownDevice } from '../devices/known.ts';
import type { DeviceRegistry } from '../devices/registry.ts';
import type { GeneralStop } from '../safety/general-stop.ts';
import type { StateStore } from '../state/state-store.ts';
import type { TopicState } from '../state/topic-state.ts';
import type { AutomationOwner, AutomationRecord, Storage } from '../storage/storage.ts';
import { checkContent, needingPerson, type CheckContext, type Checked } from './check.ts';
import { evaluate } from './conditions.ts';
import { buttonOf, isLinked, isScript, type AutomationContent } from './content.ts';
import { LiveValues } from './live-values.ts';
import { Run, type Holder, type RunResult } from './run.ts';
import { readText, withoutPlace, writeText, type ReadText } from './text.ts';
import { Timeline, type LogLine } from './timeline.ts';
import { Triggers } from './triggers.ts';
import { validateContent, type Finding } from './validate.ts';

export const automationTopic = (id: string) => `automation/${id}`;

/** One of the two: the text as it is written, or what it says. */
export interface SentContent {
  text?: string | undefined;
  content?: Record<string, unknown> | undefined;
}

export interface AutomationChanges {
  name?: string | undefined;
  icon?: string | null | undefined;
  enabled?: boolean | undefined;
  starters?: string[] | null | undefined;
}

export interface AutomationsOptions {
  storage: Storage;
  blueprints: FindBlueprint;
  accounts: Accounts;
  devices: DeviceRegistry;
  commands: Commands;
  generalStop: GeneralStop;
  state: StateStore;
  log: FastifyBaseLogger;
}

/** Why someone may not start an automation at the moment. */
type StartRefusal = NonNullable<Automation['startRefusal']>;

const REFUSALS: Record<StartRefusal, [status: number, message: string]> = {
  forbidden: [403, 'Needs the permission automations.start'],
  not_a_starter: [403, 'Your role is not among those that may start this automation'],
  automation_disabled: [409, 'This automation is disabled'],
  owner_unavailable: [409, 'The account or the access token it acts for is gone, disabled or expired: someone must save it again'],
  invalid_automation: [409, 'It cannot run as it is written, or its owner may no longer drive what it uses'],
};

interface Entry {
  record: AutomationRecord;
  read: ReadText;
  /** What it says once its blueprints have given their part: this is what is checked and run. */
  expanded: Expanded;
  timeline: Timeline;
  run: Run | undefined;
  startedAt: number;
  /** Set while something ends its run. */
  ending: Ending | undefined;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

interface Starter {
  kind: 'user' | 'trigger' | 'automation';
  name: string;
}

/** Who, or what, did something to an automation. */
export type AutomationActor =
  /** With an account or an access token. */
  | { kind: 'person'; who: AutomationOwner }
  | { kind: 'automation'; id: string; name: string; owner: AutomationOwner }
  /** `place`: `/triggers/0`. */
  | { kind: 'trigger'; place: string };

/** What happens to a run. */
export type AutomationEvent = { automation: { id: string; name: string }; run: string } & (
  | { type: 'started'; by: AutomationActor }
  /** `by` is null when nobody did it. `code`: why it failed, or what stopped it when nobody asked for a stop. */
  | { type: 'ended'; by: AutomationActor | null; result: RunResult; code: string | null }
  | { type: 'taken' | 'given_back'; by: AutomationActor; device: string; capability: string }
);

/** What ends a run from outside, besides the general stop and the server. */
interface Ending {
  by: AutomationActor;
  code: 'content_saved' | 'automation_disabled' | 'automation_deleted' | null;
}

/**
 * Keeps automations and runs them. One acts with the rights of whoever last saved its content, read again at
 * each command: everything that changes a content goes through `#save`, and nothing else changes an owner.
 */
export class Automations {
  readonly #options: AutomationsOptions;
  readonly #live: LiveValues;
  readonly #triggers: Triggers;
  readonly #entries = new Map<string, Entry>();
  readonly #listeners = new Set<() => void>();
  readonly #listListeners = new Set<() => void>();
  #observer: ((event: AutomationEvent) => void) | undefined;
  /** Made when someone looks, and again after anything it depends on changed. */
  readonly #checks = new Map<string, Checked>();
  #isClosed = false;

  constructor(options: AutomationsOptions) {
    this.#options = options;
    const { storage, accounts, devices, commands, generalStop, state } = options;
    this.#live = new LiveValues(state, devices);
    this.#triggers = new Triggers(this.#live, (id, index) => this.#fire(id, index));
    for (const record of storage.automations.list()) this.#add(record);

    commands.onAccepted((command) => this.#noteCommand(command));
    devices.onUnreachable((device) => {
      for (const { run } of [...this.#entries.values()]) run?.noteUnavailable(device);
    });
    devices.onChange(() => {
      // It may now be too sensitive for its owner.
      for (const { run } of [...this.#entries.values()]) run?.reviewOwner();
      this.#refresh();
    });
    accounts.onAccessChange((userId) => {
      for (const { record, run } of [...this.#entries.values()]) if (record.owner.userId === userId) run?.reviewOwner();
      this.#refresh();
    });
    accounts.onRoleDeleted(() => {
      for (const record of storage.automations.list()) this.#require(record.id).record = record;
      this.#refresh();
    });
    generalStop.onChange(({ action }) => {
      if (action === 'stopped') this.#endAll('general_stop');
    });
  }

  /** Arms what starts by itself. Nothing that was running before a restart of the server is resumed. */
  start(): void {
    for (const entry of this.#entries.values()) this.#arm(entry);
  }

  /** Before devices are made safe. */
  shutDown(): void {
    this.#isClosed = true;
    this.#triggers.close();
    this.#endAll('server_stopping');
  }

  /** Called when what someone sees of the list may have changed, except by a change of their own rights. */
  onChange(listener: () => void): void {
    this.#listeners.add(listener);
  }

  /** Told of what happens to each run. There is one: the log. */
  observe(observer: (event: AutomationEvent) => void): void {
    this.#observer = observer;
  }

  nameOf(id: string): string | undefined {
    return this.#entries.get(id)?.record.name;
  }

  /** Called when one comes or goes. */
  onListChange(listener: () => void): void {
    this.#listListeners.add(listener);
  }

  has(id: string): boolean {
    return this.#entries.has(id);
  }

  listRunning(): { id: string; name: string }[] {
    return [...this.#entries.values()].flatMap(({ record: { id, name }, run }) => (run ? [{ id, name }] : []));
  }

  // --- Reading

  list(auth: Auth): Automation[] {
    return [...this.#entries.values()].map((entry) => this.#show(entry, auth));
  }

  /** Those that use a blueprint, as a whole or for some of their actions. */
  usersOf(blueprint: string): { id: string; name: string; running: boolean; tokenName: string | null; ownerId: string }[] {
    return this.#using(blueprint).map(({ record: { id, name, owner }, run }) => ({
      id,
      name,
      running: run !== undefined,
      ownerId: owner.userId,
      tokenName: owner.tokenName,
    }));
  }

  /** What each automation that uses a blueprint would be told, were it of the caller with that blueprint. */
  tryBlueprint(auth: Auth, blueprint: string, find: FindBlueprint): Map<string, Problem[]> {
    return new Map(
      this.#using(blueprint).map(({ record: { id }, read }) => {
        const { content } = read;
        const problems = content ? this.#check(expand(content, find), auth, id).findings.map(read.locate) : read.problems;
        return [id, problems];
      }),
    );
  }

  get(auth: Auth, id: string): AutomationDetails {
    const entry = this.#require(id);
    const isManager = auth.permissions.has('automations.manage');
    const { read, record } = entry;
    return {
      ...this.#show(entry, auth),
      text: isManager ? record.text : null,
      content: isManager ? (read.content ?? null) : null,
      problems: isManager ? this.#problemsOf(entry) : null,
    };
  }

  /** What the live topic holds for the caller. */
  toTopic(auth: Auth): TopicState {
    const state: TopicState = {};
    for (const [order, entry] of [...this.#entries.values()].entries()) {
      const { id, name, icon, enabled } = entry.record;
      const kind = kindOf(entry);
      const values = { name, icon, order, kind, enabled, running: entry.run !== undefined, revision: revisionOf(entry.record), startLabel: labelOf(entry) };
      for (const [key, value] of Object.entries(values)) state[`${id}.${key}`] = value;
      state[`${id}.startRefusal`] = this.#refusalFor(auth, entry);
    }
    return state;
  }

  stateOf(id: string): TopicState {
    this.#require(id);
    return this.#options.state.read(automationTopic(id)) ?? {};
  }

  logOf(id: string): readonly LogLine[] {
    return this.#require(id).timeline.lines;
  }

  listRoles(): { id: string; name: string }[] {
    return this.#options.accounts.listRoles().map(({ id, name }) => ({ id, name }));
  }

  // --- Changes. Whoever asks holds `automations.manage`.

  /** Says what saving would say, and changes nothing. `of`: the one it would replace. `base`: a text that is not saved. */
  check(auth: Auth, sent: SentContent, of?: string, base?: string): AutomationCheck {
    const previous = of === undefined ? undefined : this.#require(of);
    const { read, text } = this.#read(sent, base ?? previous?.record.text);
    const checked = read.content && this.#check(expand(read.content, this.#options.blueprints), auth, of);
    const problems = [...read.problems, ...(checked?.findings ?? []).map(read.locate)];
    return {
      valid: !problems.some(({ severity }) => severity === 'error'),
      problems,
      text,
      content: read.content ?? null,
      drives: [...(checked?.drives.values() ?? [])],
    };
  }

  create(auth: Auth, { name, icon = null, enabled = true, starters = null, ...sent }: AutomationChanges & { name: string } & SentContent): AutomationDetails {
    if (this.#entries.size >= LIMITS.automations) {
      throw new ApiError(409, 'too_many_automations', `There can be at most ${LIMITS.automations} automations`);
    }
    this.#requireRoles(starters);
    const text = this.#accept(auth, sent);
    const id = firstFreeId(toReadableId(name, 'automation'), (candidate) => !this.#entries.has(candidate));
    const now = Date.now();
    const record = { id, name: name.trim(), icon, enabled, starters, owner: ownerOf(auth), text, savedAt: now, createdAt: now };
    this.#options.storage.transaction(() => this.#options.storage.automations.insert(record));
    this.#arm(this.#add(record));
    this.#refresh();
    for (const listener of this.#listListeners) listener();
    return this.get(auth, id);
  }

  /** Whoever asks becomes the owner, even if the text is the same. What it was doing ends. */
  setContent(auth: Auth, id: string, revision: string, sent: SentContent): AutomationDetails {
    const entry = this.#require(id);
    this.#requireRevision(entry, revision);
    const text = this.#accept(auth, sent, entry);
    // Two saves within a millisecond are still two.
    const savedAt = Math.max(Date.now(), entry.record.savedAt + 1);
    this.#store(entry, { ...entry.record, text, owner: ownerOf(auth), savedAt });
    this.#stop(entry, { by: { kind: 'person', who: ownerOf(auth) }, code: 'content_saved' });
    this.#reread(entry);
    this.#refresh();
    return this.get(auth, id);
  }

  /**
   * Another text of a blueprint is another content of everything that uses it: whoever asks becomes the owner of all of them, and what
   * they were doing ends. One that is no longer right is kept, and does not start. `store` writes the blueprint, `take` puts it in use.
   */
  changeBlueprint(auth: Auth, blueprint: string, store: () => void, take: () => void): void {
    const owner = ownerOf(auth);
    const changed = this.#using(blueprint).map((entry) => ({ entry, record: { ...entry.record, owner, savedAt: Math.max(Date.now(), entry.record.savedAt + 1) } }));
    this.#options.storage.transaction(() => {
      store();
      for (const { record } of changed) this.#options.storage.automations.update(record);
    });
    take();
    for (const { entry, record } of changed) {
      entry.record = record;
      this.#checks.delete(record.id);
    }
    for (const { entry } of changed) this.#stop(entry, { by: { kind: 'person', who: owner }, code: 'content_saved' });
    for (const { entry } of changed) this.#reread(entry);
    this.#refresh();
  }

  /** Puts what its blueprints say in its own text, for good. It is a save like any other. */
  detach(auth: Auth, id: string, revision: string): AutomationDetails {
    const entry = this.#require(id);
    if (entry.expanded.blueprints.size === 0) throw new ApiError(409, 'not_linked', 'This automation uses no blueprint');
    this.#requireRevision(entry, revision);
    return this.setContent(auth, id, revision, { text: this.#detached(entry) });
  }

  /** The same for all that use one blueprint, or for none: the first that cannot be saved stops everything before it starts. */
  detachFrom(auth: Auth, blueprint: string): void {
    const texts = this.#using(blueprint).map((entry) => {
      const text = this.#detached(entry, blueprint);
      try {
        this.#accept(auth, { text }, entry);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        throw new ApiError(409, 'cannot_detach', `"${entry.record.name}" cannot be detached: ${error.message}`);
      }
      return { entry, text };
    });
    for (const { entry, text } of texts) this.setContent(auth, entry.record.id, revisionOf(entry.record), { text });
  }

  #detached({ record, read, expanded }: Entry, only?: string): string {
    const { content, findings } = only === undefined ? expanded : expand(read.content!, this.#options.blueprints, only);
    if (!content) throw new ApiError(409, 'cannot_detach', `"${record.name}" cannot be detached: ${findings[0]?.message ?? 'it cannot be read'}`);
    return writeText(content, isLinked(read.content!) ? undefined : record.text);
  }

  #using(blueprint: string): Entry[] {
    return [...this.#entries.values()].filter(({ expanded }) => expanded.blueprints.has(blueprint));
  }

  #reread(entry: Entry): void {
    entry.read = readText(entry.record.text);
    entry.expanded = this.#expand(entry.read);
    this.#arm(entry);
  }

  #expand({ content }: ReadText): Expanded {
    return content ? expand(content, this.#options.blueprints) : { content: undefined, findings: [], placeOf: (path) => path, chosen: [], blueprints: new Set() };
  }

  /**
   * None of this changes the owner: so nobody may let more people use the rights of someone who has more than
   * they do themselves.
   */
  update(auth: Auth, id: string, { name, icon, enabled, starters }: AutomationChanges): AutomationDetails {
    const entry = this.#require(id);
    const { record } = entry;
    this.#requireRoles(starters);
    if (starters !== undefined && isWider(starters, record.starters)) this.#requireOwnerWithin(auth, record.owner);
    const isStarter = auth.permissions.has('automations.start') && (record.starters?.includes(auth.role.id) ?? true);
    if (enabled && !record.enabled && !isStarter) this.#requireOwnerWithin(auth, record.owner);
    this.#store(entry, {
      ...record,
      name: name?.trim() ?? record.name,
      icon: icon === undefined ? record.icon : icon,
      enabled: enabled ?? record.enabled,
      starters: starters === undefined ? record.starters : starters,
    });
    if (!entry.record.enabled) this.#stop(entry, { by: { kind: 'person', who: ownerOf(auth) }, code: 'automation_disabled' });
    if (entry.record.enabled !== record.enabled) this.#arm(entry);
    this.#refresh();
    return this.get(auth, id);
  }

  delete(auth: Auth, id: string): void {
    const entry = this.#require(id);
    this.#options.storage.transaction(() => this.#options.storage.automations.delete(id));
    this.#stop(entry, { by: { kind: 'person', who: ownerOf(auth) }, code: 'automation_deleted' });
    this.#triggers.disarm(id);
    this.#entries.delete(id);
    this.#options.state.remove(automationTopic(id));
    this.#refresh();
    for (const listener of this.#listListeners) listener();
  }

  // --- Running

  /** `revision`: what the caller saw, and confirmed, when it matters to them. */
  startBy(auth: Auth, id: string, revision?: string): TopicState {
    const entry = this.#require(id);
    if (revision !== undefined) this.#requireRevision(entry, revision);
    this.#requireStartable(auth, entry);
    this.#launch(entry, { kind: 'user', name: auth.user.displayName }, { kind: 'person', who: ownerOf(auth) });
    return this.stateOf(id);
  }

  /** Anyone who may start automations, change them, or stop everything. Does nothing when it does not run. */
  stopBy(auth: Auth, id: string): TopicState {
    const entry = this.#require(id);
    if (!mayStop(auth)) throw new ApiError(403, 'forbidden', 'Needs the permission automations.start, automations.manage or safety.stop');
    this.#stop(entry, { by: { kind: 'person', who: ownerOf(auth) }, code: null });
    return this.stateOf(id);
  }

  giveBack(auth: Auth, id: string, device: string, capability: string): TopicState {
    const entry = this.#require(id);
    const refusal = this.#starterRefusal(auth, entry.record);
    if (refusal) throw refuse(refusal);
    if (!entry.run) throw new ApiError(409, 'not_running', 'This automation does not run');
    if (!entry.run.giveBack(`${device}.${capability}`)) throw new ApiError(409, 'not_taken', 'Nobody took this from the automation');
    this.#tell(entry, entry.run, { type: 'given_back', by: { kind: 'person', who: ownerOf(auth) }, device, capability });
    return this.stateOf(id);
  }

  #fire(id: string, index: number): void {
    const entry = this.#entries.get(id);
    const content = entry?.expanded.content;
    if (!entry || !content || this.#isClosed || this.#options.generalStop.state.active) return;
    const around = { read: this.#live.read, now: () => new Date() };
    if (!(content.conditions ?? []).every((condition) => evaluate(condition, around) === true)) return;
    if (entry.run && content.when_running !== 'restart') return;
    try {
      const place = `/triggers/${index}`;
      this.#launch(entry, { kind: 'trigger', name: place }, { kind: 'trigger', place });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      entry.timeline.log('warning', error.code, `Not started: ${error.message}`);
    }
  }

  #launch(entry: Entry, by: Starter, actor: AutomationActor): void {
    if (this.#isClosed) throw new ApiError(503, 'server_stopping', 'The server is stopping');
    this.#options.generalStop.requireRunning();
    const { record, read, timeline } = entry;
    const { content, placeOf } = entry.expanded;
    const blocked = this.#blockOf(entry);
    if (blocked || !content) throw this.#refuseRun(entry, blocked ?? 'invalid_automation');
    const uses = this.#checkOf(entry);
    if (by.kind !== 'user') {
      if (needingPerson(content, uses).length > 0) {
        throw new ApiError(409, 'critical_unattended', 'It moves something critical: only a person may start it, as it is written');
      }
      if (performance.now() - entry.startedAt < LIMITS.shortestRestartMs) throw new ApiError(409, 'too_soon', 'It has just been started');
    }
    if (entry.run && content.when_running !== 'restart') throw new ApiError(409, 'already_running', 'This automation is already running');
    const others = [...this.#entries.values()].filter(({ run }) => run && run !== entry.run);
    if (others.length >= LIMITS.runs) throw new ApiError(409, 'too_many_runs', `At most ${LIMITS.runs} automations run at once`);
    if (isScript(content) && others.filter(({ run }) => run?.isScript).length >= LIMITS.scripts) {
      throw new ApiError(409, 'too_many_scripts', `At most ${LIMITS.scripts} scripts run at once`);
    }

    const former = entry.run;
    entry.ending = { by: actor, code: null };
    former?.end('restarted');
    entry.ending = undefined;
    const { commands, devices, log } = this.#options;
    const run = new Run({
      automation: record.id,
      content,
      placeOf,
      scriptLine: read.scriptLine,
      uses,
      timeline,
      commands,
      devices,
      live: this.#live,
      log,
      owner: () => this.#ownerOf(record.owner),
      check: () => this.#contextFor(this.#ownerOf(record.owner), record.id),
      inherited: former?.driven ?? new Map<string, boolean>(),
      startOther: (id) => this.#startFrom(entry, id),
      stopOther: (id) => {
        const auth = this.#ownerOf(record.owner);
        const other = this.#require(id);
        if (!mayStop(auth)) throw new ApiError(403, 'forbidden', 'Its owner may not stop automations');
        this.#stop(other, { by: actorOf(record), code: null });
      },
      onEnd: (ended, result, errorCode) => this.#noteEnd(entry, ended, result, errorCode),
    });
    entry.run = run;
    entry.startedAt = performance.now();
    timeline.begin(run.id, by.kind, by.name);
    this.#tell(entry, run, { type: 'started', by: actor });
    run.start();
    this.#notify();
  }

  /** As its owner would, and no more. */
  #startFrom({ record }: Entry, id: string): void {
    const other = this.#require(id);
    this.#requireStartable(this.#ownerOf(record.owner), other);
    this.#launch(other, { kind: 'automation', name: record.name }, actorOf(record));
  }

  /** What stops it is told with its end. Does nothing when it does not run. */
  #stop(entry: Entry, ending: Ending): void {
    entry.ending = ending;
    entry.run?.end('stopped');
    entry.ending = undefined;
  }

  #tell(entry: Entry, run: Run, event: DistributiveOmit<AutomationEvent, 'automation' | 'run'>): void {
    try {
      this.#observer?.({ automation: { id: entry.record.id, name: entry.record.name }, run: run.id, ...event });
    } catch (error) {
      this.#options.log.error({ err: error }, 'automation observer failed');
    }
  }

  #noteEnd(entry: Entry, run: Run, result: RunResult, errorCode: string | null): void {
    const { by = null, code = null } = entry.ending ?? {};
    this.#tell(entry, run, { type: 'ended', by, result, code: errorCode ?? code });
    if (entry.run === run) entry.run = undefined;
    if (this.#isClosed) return;
    this.#notify();
    if (result === 'completed' || result === 'stopped' || result === 'failed') {
      queueMicrotask(() => {
        if (!this.#isClosed) this.#triggers.noteEnd(entry.record.id, result);
      });
    }
  }

  #endAll(result: RunResult): void {
    for (const { run } of [...this.#entries.values()]) run?.end(result);
  }

  /** Called for every command accepted, before it leaves. */
  #noteCommand({ device, capability, pattern, automation, userId, tokenId }: AcceptedCommand): void {
    const running = [...this.#entries.values()].filter(({ run }) => run);
    if (running.length === 0) return;
    const targets = [capability, ...(pattern?.with ?? [])].map((key) => `${device}.${key}`);
    const from = automation && running.find(({ run }) => run!.id === automation.run);
    from?.run!.noteDriven(targets);
    let holder: Holder | undefined;
    for (const entry of running) {
      const { run, record } = entry;
      if (run === from?.run) continue;
      for (const [index, target] of targets.entries()) {
        const wasTaken = run!.isTaken(target);
        holder ??= from ? { kind: 'automation', name: from.record.name } : this.#nameOf(userId, tokenId);
        if (!run!.take(target, holder)) continue;
        from?.run!.noteTook(target, record.name);
        if (wasTaken) continue;
        const by: AutomationActor = from ? actorOf(from.record) : { kind: 'person', who: this.#identify(userId, tokenId) };
        this.#tell(entry, run!, { type: 'taken', by, device, capability: index === 0 ? capability : pattern!.with![index - 1]! });
      }
    }
  }

  #nameOf(userId: string, tokenId: string | null): Holder {
    const { userName, tokenName } = this.#identify(userId, tokenId);
    return tokenName === null ? { kind: 'user', name: userName } : { kind: 'token', name: tokenName };
  }

  #identify(userId: string, tokenId: string | null): AutomationOwner {
    const { accounts } = this.#options;
    const token = tokenId === null ? undefined : accounts.listAccessTokens(userId).find(({ id }) => id === tokenId);
    return { userId, userName: accounts.getUser(userId).displayName, tokenId, tokenName: token?.name ?? null };
  }

  // --- Rights

  /** Never the account of a token that is gone. */
  #ownerOf(owner: AutomationOwner): Auth {
    let auth: Auth;
    try {
      auth = this.#options.accounts.actFor(owner);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      throw new ApiError(409, 'owner_unavailable', REFUSALS.owner_unavailable[1]);
    }
    // An automation decides on what it reads.
    if (!auth.permissions.has('devices.view')) throw new ApiError(403, 'forbidden', 'Its owner may no longer see the devices');
    return auth;
  }

  /** Whether the one who asks may start it, whatever its state. */
  #starterRefusal(auth: Auth, { starters }: AutomationRecord): StartRefusal | null {
    if (!auth.permissions.has('automations.start')) return 'forbidden';
    return starters === null || starters.includes(auth.role.id) ? null : 'not_a_starter';
  }

  #refusalFor(auth: Auth, entry: Entry): StartRefusal | null {
    return this.#starterRefusal(auth, entry.record) ?? this.#blockOf(entry);
  }

  #requireStartable(auth: Auth, entry: Entry): void {
    const refusal = this.#refusalFor(auth, entry);
    if (refusal) throw this.#refuseRun(entry, refusal);
  }

  #refuseRun(entry: Entry, refusal: StartRefusal): ApiError {
    if (refusal !== 'invalid_automation') return refuse(refusal);
    const [first] = this.#problemsOf(entry).filter(({ severity }) => severity === 'error');
    const [status, message] = REFUSALS.invalid_automation;
    return new ApiError(status, 'invalid_automation', first ? `${message}: ${first.message}` : message);
  }

  /** What keeps it from running, whoever asks. */
  #blockOf(entry: Entry): StartRefusal | null {
    if (!entry.record.enabled) return 'automation_disabled';
    try {
      this.#ownerOf(entry.record.owner);
    } catch {
      return 'owner_unavailable';
    }
    return entry.expanded.content && !this.#checkOf(entry).findings.some(({ severity }) => severity === 'error') ? null : 'invalid_automation';
  }

  /** Whether the caller could do themselves everything the owner may do with devices. */
  #requireOwnerWithin(auth: Auth, owner: AutomationOwner): void {
    if (owner.userId === auth.user.id && owner.tokenId === ownerOf(auth).tokenId) return;
    const { permissions, restrictions, expiresAt } = this.#ownerOf(owner);
    const driving = intersect({ permissions, restrictions, expiresAt }, { permissions: new Set(['devices.control']), restrictions: { devices: null, maxSensitivity: null, ceilings: [] }, expiresAt: null });
    if (isWithin(driving, auth)) return;
    throw new ApiError(403, 'exceeds_own_rights', 'It acts for someone who may do more than you with devices: save its content to make it yours first');
  }

  #requireRoles(ids: readonly string[] | null | undefined): void {
    const known = new Set(this.listRoles().map(({ id }) => id));
    for (const [index, id] of (ids ?? []).entries()) {
      if (!known.has(id)) throw new ApiError(400, 'unknown_role', `No such role: ${id}`, { path: `/starters/${index}` });
    }
  }

  // --- Content

  /** The text to keep, once everything about it is right for whoever saves it. */
  #accept(auth: Auth, sent: SentContent, previous?: Entry): string {
    const { valid, problems, text } = this.check(auth, sent, previous?.record.id);
    if (valid && text !== null) return text;
    const first = problems.find(({ severity }) => severity === 'error')!;
    const place = first.line === null ? first.path : `line ${first.line}`;
    throw new ApiError(400, 'invalid_automation', `${first.message}${place && ` (${place})`}`, { problems });
  }

  #read({ text, content }: SentContent, previous?: string): { read: ReadText; text: string | null } {
    if ((text === undefined) === (content === undefined)) {
      throw new ApiError(400, 'invalid_request', 'Send either the text or the content');
    }
    if (text !== undefined) return { read: readText(text), text };
    const problems = validateContent(content).map(withoutPlace);
    const nowhere = readText('');
    if (problems.length > 0) return { read: { ...nowhere, content: undefined, problems }, text: null };
    const written = writeText(content as AutomationContent, previous);
    return { read: readText(written), text: written };
  }

  /** What is found is told where it was written. */
  #check(expanded: Expanded, auth: Auth | undefined, self?: string): Checked {
    const context = this.#contextFor(auth, self);
    const { content, placeOf } = expanded;
    const checked: Checked = content ? checkContent(content, context) : { findings: [], drives: new Map(), watched: new Set<string>() };
    const findings = [...expanded.findings, ...checkChosen(expanded, context.known), ...checked.findings.map((finding) => ({ ...finding, path: placeOf(finding.path) }))];
    // An input that serves in ten places is wrong once.
    const isFirst = ({ code, path }: Finding, index: number) => index === findings.findIndex((other) => other.code === code && other.path === path);
    return { ...checked, findings: findings.filter(isFirst) };
  }

  #contextFor(auth: Auth | undefined, self?: string): CheckContext {
    const { devices, storage } = this.#options;
    return {
      auth,
      self,
      known: (id) => findKnownDevice(devices, storage, id),
      find: (id) => devices.find(id),
      hasAutomation: (id) => this.#entries.has(id),
    };
  }

  /** As its owner may drive at the moment. */
  #checkOf(entry: Entry): Checked {
    const { id, owner } = entry.record;
    const known = this.#checks.get(id);
    if (known) return known;
    let auth: Auth | undefined;
    try {
      auth = this.#ownerOf(owner);
    } catch {
      // Told apart.
    }
    const checked = this.#check(entry.expanded, auth, id);
    this.#checks.set(id, checked);
    return checked;
  }

  #problemsOf(entry: Entry): Problem[] {
    return [...entry.read.problems, ...this.#checkOf(entry).findings.map(entry.read.locate)];
  }

  // ---

  #show(entry: Entry, auth: Auth): Automation {
    const { record, read, expanded } = entry;
    const { id, name, icon, enabled, starters, owner, savedAt } = record;
    let isActive = true;
    try {
      this.#options.accounts.actFor(owner);
    } catch {
      isActive = false;
    }
    const drives = [...this.#checkOf(entry).drives].map(([target, use]) => ({
      ...use,
      sharedWith: [...this.#entries.values()].filter((other) => other !== entry && this.#checkOf(other).drives.has(target)).map((other) => other.record.id),
    }));
    return {
      id,
      name,
      icon,
      kind: kindOf(entry),
      enabled,
      starters,
      owner: { userId: owner.userId, name: owner.userName, token: owner.tokenName, status: isActive ? 'active' : 'unavailable' },
      revision: revisionOf(record),
      savedAt: new Date(savedAt).toISOString(),
      triggers: expanded.content?.triggers?.filter((trigger) => !('button' in trigger)).length ?? 0,
      startLabel: labelOf(entry),
      blueprint: read.content && isLinked(read.content) ? read.content.blueprint : null,
      blueprints: [...expanded.blueprints],
      drives,
      confirm: drives.filter(({ critical, leavesSafe }) => critical && leavesSafe).map(({ device, capability }) => ({ device, capability })),
      running: entry.run !== undefined,
      startRefusal: this.#refusalFor(auth, entry),
      mayStop: mayStop(auth),
    };
  }

  #add(record: AutomationRecord): Entry {
    const topic = this.#options.state.define({ name: automationTopic(record.id), permission: 'devices.view' });
    const read = readText(record.text);
    const entry: Entry = { record, read, expanded: this.#expand(read), timeline: new Timeline(topic), run: undefined, startedAt: -Infinity, ending: undefined };
    this.#entries.set(record.id, entry);
    return entry;
  }

  #store(entry: Entry, record: AutomationRecord): void {
    this.#options.storage.transaction(() => this.#options.storage.automations.update(record));
    entry.record = record;
    this.#checks.delete(record.id);
  }

  /** From the present: what happened while it was not armed is no event. */
  #arm({ record, expanded }: Entry): void {
    const { triggers = [], conditions = [] } = expanded.content ?? {};
    if (!record.enabled || this.#isClosed) this.#triggers.disarm(record.id);
    // What it does is watched while it does it.
    else this.#triggers.arm(record.id, triggers, checkContent({ triggers, conditions, actions: [] }, this.#contextFor(undefined)).watched);
  }

  #require(id: string): Entry {
    const entry = this.#entries.get(id);
    if (!entry) throw new ApiError(404, 'unknown_automation', 'No such automation');
    return entry;
  }

  #requireRevision({ record }: Entry, revision: string): void {
    if (revisionOf(record) !== revision) throw new ApiError(409, 'content_changed', 'This automation changed meanwhile: read it again');
  }

  #refresh(): void {
    this.#checks.clear();
    this.#notify();
  }

  #notify(): void {
    for (const listener of this.#listeners) listener();
  }
}

const kindOf = ({ read, record }: Entry): 'rules' | 'script' =>
  (read.content ? isScript(read.content) : /^script:/m.test(record.text)) ? 'script' : 'rules';

export function ownerOf({ user, credential, tokenName }: Auth): AutomationOwner {
  const isToken = credential.kind === 'token';
  return { userId: user.id, userName: user.displayName, tokenId: isToken ? credential.id : null, tokenName: isToken ? tokenName : null };
}

const labelOf = ({ expanded }: Entry): string | null => (expanded.content ? buttonOf(expanded.content) : null);

const actorOf = ({ id, name, owner }: AutomationRecord): AutomationActor => ({ kind: 'automation', id, name, owner });

/** Changes at each save of the content, even of the same text: the owner may not be the same. */
export function revisionOf({ text, savedAt }: Pick<AutomationRecord, 'text' | 'savedAt'>): string {
  return createHash('sha256').update(`${savedAt} ${text}`).digest('base64url').slice(0, 22);
}

function isWider(after: readonly string[] | null, before: readonly string[] | null): boolean {
  if (before === null) return false;
  return after === null || after.some((id) => !before.includes(id));
}

const mayStop = ({ permissions }: Auth) => permissions.has('automations.start') || permissions.has('automations.manage') || permissions.has('safety.stop');

function refuse(refusal: StartRefusal): ApiError {
  const [status, message] = REFUSALS[refusal];
  return new ApiError(status, refusal, message);
}
