import type { CapabilityValue } from '@nexumplus/sdk';
import type { Auth } from '../access/accounts.ts';
import type { AutomationActor, AutomationEvent } from '../automations/automations.ts';
import type { AcceptedCommand, CommandKind, CommandObserver, CommandOrigin, RefusedCommand } from '../devices/commands.ts';
import type { DeviceRegistry } from '../devices/registry.ts';
import type { AutomationOwner } from '../storage/storage.ts';
import type { Clock } from './clock.ts';
import { MINUTE, SECOND, type LineFilter, type LogLine } from './model.ts';

/** Commands further apart than that are two lines. */
export const GAP_MS = 5 * SECOND;
/** A line gathers no more than that, so that a long rise can still be followed. */
export const SPAN_MS = MINUTE;
/** The lines of one author: many at once, then one a second. Beyond that they are counted, not kept. */
const LINES_BURST = 600;
const LINES_PER_SECOND = 1;
/** Growing at once, then waiting for a file that does not take them. */
const MAX_OPEN = 2_000;
const MAX_WAITING = 5_000;
/** Kept at hand for whoever starts following. */
const RECENT = 30;
const TEXT_LENGTH = 200;

interface OpenLine {
  line: LogLine;
  /** On the clock of `performance.now()`. */
  startedAt: number;
  lastAt: number;
}

interface Allowance {
  left: number;
  at: number;
}

export interface LogRecorderOptions {
  clock: Clock;
  devices: DeviceRegistry;
  nameOfAutomation: (id: string) => string | undefined;
  /** Called when there is something to write that there was not. */
  onWaiting: () => void;
  /** Called with a line that came, grew or ended. */
  onLine: (line: LogLine) => void;
}

/**
 * Turns what happens into lines, in memory: nothing here waits for anything. Commands that follow each other on one
 * capability from one author are one line, refused ones too, so that what is kept does not depend on how fast they come.
 */
export class LogRecorder implements CommandObserver {
  readonly #options: LogRecorderOptions;
  readonly #open = new Map<string, OpenLine>();
  /** Ended or changed since they were written. */
  readonly #waiting = new Map<number, LogLine>();
  /** On their way to the file. */
  #leaving: LogLine[] = [];
  /** The line of each accepted command, to say later that it failed. */
  #lines = new WeakMap<AcceptedCommand, LogLine>();
  readonly #allowances = new Map<string, Allowance>();
  #recent: LogLine[] = [];
  #count = 0;

  constructor(options: LogRecorderOptions) {
    this.#options = options;
  }

  get hasOpen(): boolean {
    return this.#open.size > 0;
  }

  get waiting(): number {
    return this.#waiting.size;
  }

  /** The last lines, from the oldest. */
  get recent(): readonly LogLine[] {
    return this.#recent;
  }

  isGrowing(line: LogLine): boolean {
    for (const open of this.#open.values()) if (open.line === line) return true;
    return false;
  }

  /** The ids given so far follow those of the file, once it could be read. */
  continueFrom(lastId: number): void {
    if (lastId === 0) return;
    const lines = new Set([...this.#recent, ...this.#waiting.values(), ...[...this.#open.values()].map(({ line }) => line)]);
    this.#waiting.clear();
    for (const line of lines) line.id += lastId;
    this.#count += lastId;
    for (const line of lines) if (!this.isGrowing(line)) this.#waiting.set(line.id, line);
  }

  // --- What happens

  onAccepted(command: AcceptedCommand, { kind, auth, values }: Parameters<CommandObserver['onAccepted']>[1]): void {
    const { device, capability, applied, limitedBy, automation } = command;
    const author = authorOf(auth, automation);
    const line = this.#gather(`${kind} ${device} ${capability} ${author} ${automation?.run}`, author, () => ({
      ...this.#aboutCommand(kind, device, capability, auth, automation),
      outcome: 'accepted',
    }));
    if (!line) return;
    this.#lines.set(command, line);
    if (values) this.#addValues(line, values.first, values.last, values.lowest, values.highest);
    else this.#addValues(line, applied, applied, applied, applied);
    line.durationMs = command.durationMs;
    if (command.pattern) {
      const { points, loop, with: companions } = command.pattern;
      Object.assign(line, { patternPoints: points, patternLoop: loop, patternWith: companions?.join(' ') ?? null });
    }
    if (limitedBy !== null) {
      line.limitedCount += 1;
      line.limitedBy = limitedBy;
      line.requested = shorten(command.requested);
      if (line.outcome === 'accepted') line.outcome = 'limited';
    }
    this.#options.onLine(line);
  }

  onFailed(command: AcceptedCommand, code: string): void {
    const line = this.#lines.get(command);
    if (!line) return;
    line.failedCount += 1;
    line.outcome = 'failed';
    line.code = code;
    // It may have been written already.
    if (!this.isGrowing(line)) this.#wait(line);
    this.#options.onLine(line);
  }

  onRefused({ kind, device: id, capability: key, requested, code, automation }: RefusedCommand, auth: Auth): void {
    const author = authorOf(auth, automation);
    // What does not exist can be asked for in endless ways: it is one line.
    const device = this.#options.devices.find(id);
    const isKnown = device && (key === null || device.findCapability(key) !== undefined);
    const target = isKnown ? `${id} ${key}` : device ? id : '';
    const line = this.#gather(`refused ${kind} ${target} ${author} ${automation?.run} ${code}`, author, () => ({
      ...this.#aboutCommand(kind, id, key, auth, automation),
      outcome: 'refused',
      code,
    }));
    if (!line) return;
    this.#addValues(line, requested, requested, requested, requested);
    this.#options.onLine(line);
  }

  onAutomation(event: AutomationEvent): void {
    const { type, automation, run, by } = event;
    const about: Partial<LogLine> = { automationId: automation.id, automationName: automation.name, run, ...(by && aboutActor(by)) };
    if (type === 'ended') Object.assign(about, { outcome: event.result, code: event.code });
    if (type === 'taken' || type === 'given_back') Object.assign(about, this.#aboutTarget(event.device, event.capability));
    const author = by?.kind === 'person' ? (by.who.tokenId ?? by.who.userId) : automation.id;
    if (!this.#mayAdd(author, about)) return;
    const line = this.#create({ kind: `automation_${type}`, ...about });
    line.count = 1;
    this.#wait(line);
    this.#options.onLine(line);
  }

  // --- What becomes of lines

  /** Ends those that will not grow any more, or all of them. */
  settle(isAll = false): void {
    const now = performance.now();
    for (const [key, open] of this.#open) {
      if (isAll || now - open.lastAt > GAP_MS || now - open.startedAt > SPAN_MS) this.#end(key, open);
    }
  }

  /** What is to be written now. `finish` says how it went. */
  takeWaiting(): LogLine[] {
    this.#leaving = [...this.#waiting.values()];
    this.#waiting.clear();
    return this.#leaving;
  }

  finish(isWritten: boolean): void {
    const lines = this.#leaving;
    this.#leaving = [];
    // Those that changed meanwhile wait already.
    if (!isWritten) for (const line of lines) this.#wait(line);
  }

  /** Those that are not in the file, or have changed since. */
  listUnwritten(filter: LineFilter): LogLine[] {
    const lines = new Set([...this.#leaving, ...this.#waiting.values(), ...[...this.#open.values()].map(({ line }) => line)]);
    return [...lines].filter((line) => isWanted(line, filter));
  }

  /** Forgets those that suit. Those that grow start again with the next command. */
  forget(isForgotten: (line: LogLine) => boolean): void {
    for (const [key, { line }] of this.#open) if (isForgotten(line)) this.#open.delete(key);
    for (const [id, line] of this.#waiting) if (isForgotten(line)) this.#waiting.delete(id);
    this.#leaving = this.#leaving.filter((line) => !isForgotten(line));
    this.#recent = this.#recent.filter((line) => !isForgotten(line));
    // A command that fails late must not bring its line back.
    this.#lines = new WeakMap();
  }

  /** What is still in memory happened later than was thought. */
  shift(byMs: number): void {
    const lines = new Set([...this.#waiting.values(), ...[...this.#open.values()].map(({ line }) => line)]);
    for (const line of lines) {
      line.at += byMs;
      line.until += byMs;
      this.#options.onLine(line);
    }
  }

  // ---

  /** The line to add a command to: the one that grows, or a new one. Undefined when it is not kept. */
  #gather(key: string, author: string, describe: () => Partial<LogLine> & Pick<LogLine, 'kind'>): LogLine | undefined {
    const now = performance.now();
    let open = this.#open.get(key);
    if (open && (now - open.lastAt > GAP_MS || now - open.startedAt > SPAN_MS)) {
      this.#end(key, open);
      open = undefined;
    }
    if (!open) {
      const described = describe();
      if (!this.#mayAdd(author, described)) return undefined;
      const line = this.#create(described);
      open = { line, startedAt: now, lastAt: now };
      this.#open.set(key, open);
      this.#options.onWaiting();
    }
    open.lastAt = now;
    open.line.until = open.line.at + Math.round(now - open.startedAt);
    open.line.count += 1;
    return open.line;
  }

  #end(key: string, { line }: OpenLine): void {
    this.#open.delete(key);
    this.#wait(line);
    this.#options.onLine(line);
  }

  #wait(line: LogLine): void {
    this.#waiting.set(line.id, line);
    if (this.#waiting.size > MAX_WAITING) {
      // The file takes nothing. What is told of the lost ones is one line, which is the oldest from then on.
      let lost = 0;
      let latest: LogLine | undefined;
      for (const [id, oldest] of this.#waiting) {
        if (this.#waiting.size <= MAX_WAITING * 0.9) break;
        this.#waiting.delete(id);
        lost += oldest.count;
        latest = oldest;
      }
      if (latest) this.#waiting.set(latest.id, { ...EMPTY, id: latest.id, at: latest.at, until: latest.until, kind: 'not_kept', count: lost });
    }
    this.#options.onWaiting();
  }

  #create(about: Partial<LogLine> & Pick<LogLine, 'kind'>): LogLine {
    const at = this.#options.clock.now();
    const line: LogLine = { ...EMPTY, id: (this.#count += 1), at, until: at, ...about };
    this.#recent.push(line);
    if (this.#recent.length > RECENT) this.#recent.shift();
    return line;
  }

  /** Whether this author may have one more line. Otherwise it is counted, in one line a minute. */
  #mayAdd(author: string, about: Partial<LogLine>): boolean {
    const now = performance.now();
    let allowance = this.#allowances.get(author);
    if (!allowance) {
      // Those that are full again say nothing.
      if (this.#allowances.size >= 1_000) {
        for (const [key, { at }] of this.#allowances) if (now - at > (LINES_BURST / LINES_PER_SECOND) * SECOND) this.#allowances.delete(key);
      }
      this.#allowances.set(author, (allowance = { left: LINES_BURST, at: now }));
    }
    allowance.left = Math.min(LINES_BURST, allowance.left + ((now - allowance.at) / SECOND) * LINES_PER_SECOND);
    allowance.at = now;
    if (allowance.left >= 1 && this.#open.size < MAX_OPEN) {
      allowance.left -= 1;
      return true;
    }
    const key = `not_kept ${author}`;
    let open = this.#open.get(key);
    if (open && now - open.startedAt > SPAN_MS) {
      this.#end(key, open);
      open = undefined;
    }
    if (!open) {
      const { by = null, accountId = null, accountName = null, tokenId = null, tokenName = null, automationId = null, automationName = null } = about;
      const line = this.#create({ kind: 'not_kept', by, accountId, accountName, tokenId, tokenName, automationId, automationName });
      this.#open.set(key, (open = { line, startedAt: now, lastAt: now }));
      this.#options.onWaiting();
    }
    open.lastAt = now;
    open.line.until = open.line.at + Math.round(now - open.startedAt);
    open.line.count += 1;
    this.#options.onLine(open.line);
    return false;
  }

  #addValues(line: LogLine, first: CapabilityValue, last: CapabilityValue, lowest: CapabilityValue, highest: CapabilityValue): void {
    if (line.count === 1) line.first = shorten(first);
    line.last = shorten(last);
    if (typeof lowest === 'number' && typeof highest === 'number') {
      line.lowest = Math.min(line.lowest ?? Infinity, lowest);
      line.highest = Math.max(line.highest ?? -Infinity, highest);
    }
  }

  #aboutCommand(kind: CommandKind, device: string, capability: string | null, auth: Auth, origin: CommandOrigin | undefined): Partial<LogLine> & Pick<LogLine, 'kind'> {
    const { user, credential, tokenName } = auth;
    const isToken = credential.kind === 'token';
    const name = origin && (this.#options.nameOfAutomation(origin.id) ?? origin.id);
    return {
      kind,
      ...this.#aboutTarget(device, capability),
      by: origin ? 'automation' : isToken ? 'token' : 'account',
      accountId: user.id,
      accountName: user.displayName,
      tokenId: isToken ? credential.id : null,
      tokenName: isToken ? tokenName : null,
      ...(origin && { byAutomationId: origin.id, byAutomationName: name, automationId: origin.id, automationName: name, run: origin.run }),
    };
  }

  #aboutTarget(id: string, key: string | null): Partial<LogLine> {
    const device = this.#options.devices.find(id);
    const capability = key === null ? undefined : device?.findCapability(key);
    return {
      deviceId: id.slice(0, TEXT_LENGTH),
      deviceName: device?.name ?? null,
      capability: key?.slice(0, TEXT_LENGTH) ?? null,
      capabilityName: capability?.name ?? null,
      unit: (capability && 'unit' in capability && capability.unit) || null,
    };
  }
}

const EMPTY: Omit<LogLine, 'id' | 'at' | 'until' | 'kind'> = {
  deviceId: null,
  deviceName: null,
  capability: null,
  capabilityName: null,
  unit: null,
  first: null,
  last: null,
  lowest: null,
  highest: null,
  count: 0,
  durationMs: null,
  limitedCount: 0,
  limitedBy: null,
  requested: null,
  failedCount: 0,
  patternPoints: null,
  patternLoop: null,
  patternWith: null,
  by: null,
  accountId: null,
  accountName: null,
  tokenId: null,
  tokenName: null,
  byAutomationId: null,
  byAutomationName: null,
  trigger: null,
  automationId: null,
  automationName: null,
  run: null,
  outcome: null,
  code: null,
};

/** Those the topic shows. */
export const LINE_FIELDS: readonly string[] = ['at', 'until', 'kind', 'growing', ...Object.keys(EMPTY)];

/** Whose allowance a line counts for. */
const authorOf = ({ user, credential }: Auth, origin: CommandOrigin | undefined): string =>
  origin?.id ?? (credential.kind === 'token' ? credential.id : user.id);

function aboutActor(actor: AutomationActor): Partial<LogLine> {
  const aboutOwner = ({ userId, userName, tokenId, tokenName }: AutomationOwner) => ({ accountId: userId, accountName: userName, tokenId, tokenName });
  switch (actor.kind) {
    case 'person':
      return { by: actor.who.tokenId === null ? 'account' : 'token', ...aboutOwner(actor.who) };
    case 'automation':
      return { by: 'automation', byAutomationId: actor.id, byAutomationName: actor.name, ...aboutOwner(actor.owner) };
    case 'trigger':
      return { by: 'trigger', trigger: actor.place };
  }
}

/** A text to show or say may be long, and only has to be recognised. */
const shorten = (value: CapabilityValue): CapabilityValue => (typeof value === 'string' ? value.slice(0, TEXT_LENGTH) : value);

/** The same conditions as `HistoryFile.readLines`. */
function isWanted(line: LogLine, { before, device, capability, account, token, automation, run, kinds, outcomes, from, to }: LineFilter): boolean {
  return (
    (before === undefined || line.id < before) &&
    (device === undefined || line.deviceId === device) &&
    (capability === undefined || line.capability === capability) &&
    (account === undefined || line.accountId === account) &&
    (token === undefined || line.tokenId === token) &&
    (automation === undefined || line.automationId === automation) &&
    (run === undefined || line.run === run) &&
    (kinds === undefined || kinds.includes(line.kind)) &&
    (outcomes === undefined || (line.outcome !== null && outcomes.includes(line.outcome))) &&
    (from === undefined || line.until >= from) &&
    (to === undefined || line.at <= to)
  );
}
