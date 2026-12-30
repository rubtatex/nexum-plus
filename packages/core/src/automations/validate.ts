import { Script } from 'node:vm';
import type { Problem } from '../api/errors.ts';
import { AUTOMATION_LIMITS as LIMITS } from '../api/limits.ts';
import { parseDuration, parseTarget, parseTime } from './content.ts';

/** A problem before anyone looked for its place in the text. */
export type Finding = Omit<Problem, 'line' | 'column'> & { /** Of the script, from its first line. */ scriptLine?: number };

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const TOP_KEYS = ['when_running', 'triggers', 'conditions', 'allow_critical_unattended', 'actions', 'uses', 'script'];
const COMPARISON = ['is', 'above', 'below'];
/** Each action by the key that names it, with the others it takes. */
const ACTIONS: Record<string, readonly string[]> = {
  set: ['to', 'over', 'optional'],
  act: ['for', 'optional'],
  play: ['points', 'lasts', 'loop', 'interpolation', 'for', 'optional'],
  end_pattern: ['optional'],
  wait: [],
  wait_until: ['at_most'],
  repeat: ['until', 'actions'],
  choose: ['else'],
  pick: [],
  together: [],
  start_automation: [],
  stop_automation: [],
  finish: [],
};
const ID = /^[a-z0-9_]{1,80}$/;

type Json = Record<string, unknown>;

/** Checks the shape of a content, whatever it is, and finds everything wrong at once. Knows nothing of devices. */
export function validateContent(content: unknown): Finding[] {
  const validator = new Validator();
  validator.content(content);
  return validator.findings;
}

/** One action, as a script asks for it. */
export function validateAction(action: unknown): Finding[] {
  const validator = new Validator();
  validator.action(action, '', 0);
  return validator.findings;
}

class Validator {
  readonly findings: Finding[] = [];
  #actions = 0;
  #conditions = 0;

  content(value: unknown): void {
    const content = this.#object(value, '', TOP_KEYS);
    if (!content) return;
    const { when_running: mode, triggers, conditions, allow_critical_unattended: allowed, uses, script } = content;
    this.#oneOf(mode, '/when_running', ['ignore', 'restart']);
    this.#boolean(allowed, '/allow_critical_unattended');
    if (triggers !== undefined) this.#list(triggers, '/triggers', LIMITS.triggers, (item, path) => this.#trigger(item, path));
    if (conditions !== undefined) this.#list(conditions, '/conditions', LIMITS.conditions, (item, path) => this.#condition(item, path, 0));

    if ('script' in content) {
      if ('actions' in content) this.#fail('/actions', 'unknown_key', 'An automation has either actions or a script');
      if (uses === undefined) this.#fail('', 'missing_key', 'A script needs "uses": the devices it touches');
      else this.#uses(uses);
      this.#script(script);
    } else {
      if ('uses' in content) this.#fail('/uses', 'unknown_key', '"uses" only goes with a script');
      if (content.actions === undefined) this.#fail('', 'missing_key', 'It needs "actions", or a "script"');
      else this.#actionList(content.actions, '/actions', 0);
    }
  }

  #uses(value: unknown): void {
    const uses = this.#object(value, '/uses', ['drives', 'capabilities', 'attributes']);
    for (const [key, list] of Object.entries(uses ?? {})) {
      this.#list(list, `/uses/${key}`, 200, (item, path) => this.#target(item, path), 0);
      if (Array.isArray(list) && new Set(list).size !== list.length) this.#fail(`/uses/${key}`, 'invalid_value', 'Something is there twice');
    }
  }

  /** Only compiled: it never runs in this process. */
  #script(value: unknown): void {
    if (typeof value !== 'string' || value.trim() === '') {
      this.#fail('/script', 'invalid_value', 'It takes the text of the script');
      return;
    }
    // What a refused import leaves behind comes from outside the script: better not to let it happen.
    const imported = /(?<!(?<!\.\.)\.|[$\w])import(?:\s|\/\*[^]*?\*\/|\/\/.*)*[.(]/.exec(value);
    if (imported) {
      const scriptLine = value.slice(0, imported.index).split('\n').length;
      this.findings.push({ severity: 'error', code: 'script_import', message: 'A script cannot import anything', path: '/script', scriptLine });
    }
    try {
      new Script(`(async () => { "use strict";\n${value}\n})`, { filename: 'script', lineOffset: -1 });
    } catch (error) {
      const { message, stack = '' } = error as Error;
      const line = /^script:(\d+)/.exec(stack)?.[1];
      const place = line === undefined ? {} : { scriptLine: Math.max(1, Math.min(Number(line), value.split('\n').length)) };
      this.findings.push({ severity: 'error', code: 'script_syntax', message, path: '/script', ...place });
    }
  }

  #trigger(value: unknown, path: string): void {
    const trigger = this.#object(value, path, ['time', 'days', 'capability', 'attribute', ...COMPARISON, 'changes', 'device', 'becomes', 'automation', 'ends']);
    if (!trigger) return;
    const kind = this.#kindOf(trigger, path, ['time', 'capability', 'attribute', 'device', 'automation'], 'trigger');
    switch (kind) {
      case 'time':
        this.#only(trigger, path, ['time', 'days']);
        this.#time(trigger.time, `${path}/time`);
        if ('days' in trigger) this.#days(trigger.days, `${path}/days`);
        break;
      case 'capability':
      case 'attribute':
        this.#target(trigger[kind], `${path}/${kind}`);
        if ('changes' in trigger) {
          this.#only(trigger, path, [kind, 'changes']);
          if (trigger.changes !== true) this.#fail(`${path}/changes`, 'invalid_value', 'It takes true');
        } else {
          this.#only(trigger, path, [kind, ...COMPARISON]);
          this.#comparison(trigger, path);
        }
        break;
      case 'device':
        this.#only(trigger, path, ['device', 'becomes']);
        this.#id(trigger.device, `${path}/device`);
        this.#oneOf(trigger.becomes, `${path}/becomes`, ['available', 'unavailable'], true);
        break;
      case 'automation':
        this.#only(trigger, path, ['automation', 'ends']);
        this.#id(trigger.automation, `${path}/automation`);
        this.#oneOf(trigger.ends, `${path}/ends`, ['completed', 'stopped', 'failed', 'any'], true);
        break;
    }
  }

  #condition(value: unknown, path: string, depth: number): void {
    this.#conditions += 1;
    if (this.#conditions === LIMITS.conditions + 1) this.#fail(path, 'too_many', `There can be ${LIMITS.conditions} conditions at most`);
    if (this.#conditions > LIMITS.conditions || this.#isTooDeep(path, depth)) return;
    const condition = this.#object(value, path, ['capability', 'attribute', ...COMPARISON, 'device', 'after', 'before', 'days', 'all', 'any', 'not']);
    if (!condition) return;
    const isAboutTime = ['after', 'before', 'days'].some((key) => key in condition);
    const kind = isAboutTime ? 'time' : this.#kindOf(condition, path, ['capability', 'attribute', 'device', 'all', 'any', 'not'], 'condition');
    switch (kind) {
      case 'time':
        this.#only(condition, path, ['after', 'before', 'days']);
        if ('after' in condition) this.#time(condition.after, `${path}/after`);
        if ('before' in condition) this.#time(condition.before, `${path}/before`);
        if ('days' in condition) this.#days(condition.days, `${path}/days`);
        if ('after' in condition && condition.after === condition.before) {
          this.#fail(path, 'invalid_value', '"after" and "before" are the same: it would never be met');
        }
        break;
      case 'capability':
      case 'attribute':
        this.#only(condition, path, [kind, ...COMPARISON]);
        this.#target(condition[kind], `${path}/${kind}`);
        this.#comparison(condition, path);
        break;
      case 'device':
        this.#only(condition, path, ['device', 'is']);
        this.#id(condition.device, `${path}/device`);
        this.#oneOf(condition.is, `${path}/is`, ['available', 'unavailable'], true);
        break;
      case 'all':
      case 'any':
        this.#only(condition, path, [kind]);
        this.#list(condition[kind], `${path}/${kind}`, LIMITS.conditions, (item, at) => this.#condition(item, at, depth + 1));
        break;
      case 'not':
        this.#only(condition, path, [kind]);
        this.#condition(condition.not, `${path}/not`, depth + 1);
        break;
    }
  }

  #actionList(value: unknown, path: string, depth: number): void {
    this.#list(value, path, LIMITS.actions, (item, at) => this.action(item, at, depth));
  }

  action(value: unknown, path: string, depth: number): void {
    this.#actions += 1;
    if (this.#actions === LIMITS.actions + 1) this.#fail(path, 'too_many', `There can be ${LIMITS.actions} actions at most`);
    if (this.#actions > LIMITS.actions || this.#isTooDeep(path, depth)) return;
    const names = Object.keys(ACTIONS);
    const action = this.#object(value, path, [...new Set(['note', ...names, ...Object.values(ACTIONS).flat()])]);
    if (!action) return;
    const kind = this.#kindOf(action, path, names, 'action');
    if (!kind) return;
    this.#only(action, path, [kind, 'note', ...ACTIONS[kind]!]);
    if ('note' in action) this.#text(action.note, `${path}/note`, LIMITS.noteLength);
    this.#boolean(action.optional, `${path}/optional`);
    const at = `${path}/${kind}`;
    const { [kind]: main } = action;
    const branches = (list: unknown, more: readonly string[], max: number, check?: (branch: Json, path: string) => void) =>
      this.#list(list, at, max, (item, place) => {
        const branch = this.#object(item, place, [...more, 'actions']);
        if (!branch) return;
        check?.(branch, place);
        if (this.#has(branch, place, 'actions')) this.#actionList(branch.actions, `${place}/actions`, depth + 1);
      });

    switch (kind) {
      case 'set':
        this.#target(main, at);
        if (this.#has(action, path, 'to')) this.#drawn(action.to, `${path}/to`, 'number', (to, place) => this.#scalar(to, place));
        if ('over' in action) this.#duration(action.over, `${path}/over`, LIMITS.shortestWaitMs, LIMITS.longestMoveMs);
        break;
      case 'act':
        this.#target(main, at);
        if ('for' in action) this.#duration(action.for, `${path}/for`, 1, LIMITS.longestMoveMs);
        break;
      case 'play':
        this.#target(main, at);
        this.#pattern(action, path);
        break;
      case 'end_pattern':
        this.#target(main, at);
        break;
      case 'wait':
        this.#duration(main, at, LIMITS.shortestWaitMs, LIMITS.longestWaitMs);
        break;
      case 'wait_until':
        this.#condition(main, at, 0);
        if ('at_most' in action) this.#duration(action.at_most, `${path}/at_most`, LIMITS.shortestWaitMs, LIMITS.longestWaitMs);
        break;
      case 'repeat':
        if (main !== 'forever') {
          this.#drawn(main, at, 'number', (times, place) => {
            if (Number.isInteger(times) && Number(times) >= 1 && Number(times) <= LIMITS.repeats) return;
            this.#fail(place, 'invalid_value', `It takes a number of times from 1 to ${LIMITS.repeats}, or forever`);
          });
        }
        if ('until' in action) this.#condition(action.until, `${path}/until`, 0);
        if (this.#has(action, path, 'actions')) this.#actionList(action.actions, `${path}/actions`, depth + 1);
        break;
      case 'choose':
        branches(main, ['if'], LIMITS.actions, (branch, place) => {
          if (this.#has(branch, place, 'if')) this.#condition(branch.if, `${place}/if`, 0);
        });
        if ('else' in action) this.#actionList(action.else, `${path}/else`, depth + 1);
        break;
      case 'pick':
        branches(main, ['weight'], LIMITS.actions, ({ weight }, place) => {
          if (weight === undefined || (typeof weight === 'number' && weight > 0 && weight <= 1_000_000)) return;
          this.#fail(`${place}/weight`, 'invalid_value', 'A weight is a number above 0');
        });
        break;
      case 'together':
        branches(main, [], LIMITS.branches);
        break;
      case 'start_automation':
      case 'stop_automation':
        this.#id(main, at);
        break;
      case 'finish':
        this.#oneOf(main, at, ['as_is', 'safe'], true);
        break;
    }
  }

  #pattern(action: Json, path: string): void {
    this.#boolean(action.loop, `${path}/loop`);
    this.#oneOf(action.interpolation, `${path}/interpolation`, ['linear', 'step']);
    if ('lasts' in action) this.#moment(action.lasts, `${path}/lasts`, 20, LIMITS.longestMoveMs);
    if ('for' in action) {
      this.#duration(action.for, `${path}/for`, LIMITS.shortestWaitMs, LIMITS.longestWaitMs);
      if (action.loop !== true) this.#fail(`${path}/for`, 'invalid_value', '"for" only goes with "loop: true": otherwise it lasts what it lasts');
    }
    if (!this.#has(action, path, 'points')) return;
    this.#list(action.points, `${path}/points`, LIMITS.patternPoints, (item, at) => {
      const point = this.#object(item, at, ['at', 'value', 'with']);
      if (!point) return;
      if (this.#has(point, at, 'at')) this.#moment(point.at, `${at}/at`, 0, LIMITS.longestMoveMs);
      if (this.#has(point, at, 'value')) this.#number(point.value, `${at}/value`);
      if (!('with' in point)) return;
      if (!isObject(point.with)) this.#fail(`${at}/with`, 'invalid_value', 'It takes values by capability');
      else for (const [key, value] of Object.entries(point.with)) this.#number(value, `${at}/with/${escape(key)}`);
    });
  }

  // --- Values

  #comparison(value: Json, path: string): void {
    const { is, above, below } = value;
    if ('is' in value) {
      this.#scalar(is, `${path}/is`);
      if ('above' in value || 'below' in value) this.#fail(path, 'invalid_value', 'It takes either "is", or "above" and "below"');
      return;
    }
    if (!('above' in value) && !('below' in value)) {
      this.#fail(path, 'missing_key', 'It needs "is", "above" or "below"');
      return;
    }
    if ('above' in value) this.#number(above, `${path}/above`);
    if ('below' in value) this.#number(below, `${path}/below`);
    if (typeof above === 'number' && typeof below === 'number' && above >= below) {
      this.#fail(path, 'invalid_value', 'No value is above the one and below the other');
    }
  }

  #duration(value: unknown, path: string, min: number, max: number): void {
    this.#drawn(value, path, 'duration', (item, at) => this.#moment(item, at, min, max));
  }

  #moment(value: unknown, path: string, min: number, max: number): void {
    const ms = parseDuration(value);
    if (ms === undefined) this.#fail(path, 'invalid_duration', 'It takes a duration such as 10s, 1m30s or 500ms');
    else if (ms < min || ms > max) this.#fail(path, 'invalid_duration', `It goes from ${min} ms to ${max / 3_600_000} hours`);
  }

  /** One value, or `between` with two of them in order. */
  #drawn(value: unknown, path: string, of: 'number' | 'duration', check: (value: unknown, path: string) => void): void {
    if (!isObject(value)) {
      check(value, path);
      return;
    }
    const range = this.#object(value, path, ['between']);
    if (!range) return;
    const { between } = range;
    if (!Array.isArray(between) || between.length !== 2) {
      this.#fail(`${path}/between`, 'invalid_value', 'It takes two bounds: between: [1, 5]');
      return;
    }
    const before = this.findings.length;
    for (const [index, bound] of between.entries()) {
      if (of === 'number') this.#number(bound, `${path}/between/${index}`);
      if (this.findings.length === before) check(bound, `${path}/between/${index}`);
    }
    if (this.findings.length > before) return;
    const [low, high] = between.map((bound) => (of === 'number' ? Number(bound) : parseDuration(bound)!));
    if (low! > high!) this.#fail(`${path}/between`, 'invalid_value', 'The first bound is above the second');
  }

  #scalar(value: unknown, path: string): void {
    if (typeof value === 'number') this.#number(value, path);
    else if (typeof value !== 'boolean' && typeof value !== 'string') this.#fail(path, 'invalid_value', 'It takes a number, a text, true or false');
  }

  #number(value: unknown, path: string): void {
    if (typeof value !== 'number' || !Number.isFinite(value)) this.#fail(path, 'invalid_value', 'It takes a number');
  }

  #boolean(value: unknown, path: string): void {
    if (value !== undefined && typeof value !== 'boolean') this.#fail(path, 'invalid_value', 'It takes true or false');
  }

  #text(value: unknown, path: string, max: number): void {
    if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
      this.#fail(path, 'invalid_value', `It takes a text of ${max} characters at most`);
    }
  }

  #oneOf(value: unknown, path: string, options: readonly string[], isRequired = false): void {
    if (value === undefined && !isRequired) return;
    if (typeof value !== 'string' || !options.includes(value)) this.#fail(path, 'invalid_value', `It takes ${options.join(' or ')}`);
  }

  #time(value: unknown, path: string): void {
    if (parseTime(value) === undefined) this.#fail(path, 'invalid_time', 'It takes a time of day such as "07:30"');
  }

  #days(value: unknown, path: string): void {
    this.#list(value, path, DAYS.length, (day, at) => this.#oneOf(day, at, DAYS, true));
    if (Array.isArray(value) && new Set(value).size !== value.length) this.#fail(path, 'invalid_value', 'A day is there twice');
  }

  #target(value: unknown, path: string): void {
    if (!parseTarget(value)) this.#fail(path, 'invalid_target', 'It takes a device and a key: living_room_box.level');
  }

  #id(value: unknown, path: string): void {
    if (typeof value !== 'string' || !ID.test(value)) this.#fail(path, 'invalid_target', 'It takes an id: living_room_box');
  }

  // --- Structure

  #kindOf(value: Json, path: string, names: readonly string[], what: string): string | undefined {
    const found = names.filter((name) => name in value);
    if (found.length === 1) return found[0];
    if (found.length === 0) this.#fail(path, 'missing_key', `This ${what} needs one of: ${names.join(', ')}`);
    else this.#fail(path, 'invalid_value', `One ${what} at a time: it has ${found.join(' and ')}`);
    return undefined;
  }

  #only(value: Json, path: string, keys: readonly string[]): void {
    for (const key of Object.keys(value)) {
      if (!keys.includes(key)) this.#fail(`${path}/${escape(key)}`, 'unknown_key', `"${key}" does not go with "${keys[0]}"`);
    }
  }

  #has(value: Json, path: string, key: string): boolean {
    if (value[key] !== undefined) return true;
    this.#fail(path, 'missing_key', `It needs "${key}"`);
    return false;
  }

  #object(value: unknown, path: string, keys: readonly string[]): Json | undefined {
    if (!isObject(value)) {
      this.#fail(path, 'invalid_value', `It takes keys and values: ${keys.slice(0, 5).join(', ')}…`);
      return undefined;
    }
    const unknown = Object.keys(value).filter((key) => !keys.includes(key));
    for (const key of unknown) this.#fail(`${path}/${escape(key)}`, 'unknown_key', `Unknown key "${key.slice(0, 64)}"`);
    return Object.fromEntries(Object.entries(value).filter(([key]) => !unknown.includes(key)));
  }

  #list(value: unknown, path: string, max: number, check: (item: unknown, path: string) => void, min = 1): void {
    if (!Array.isArray(value)) this.#fail(path, 'invalid_value', 'It takes a list');
    else if (value.length < min) this.#fail(path, 'invalid_value', 'It is empty');
    else if (value.length > max) this.#fail(path, 'too_many', `It holds ${max} at most`);
    else for (const [index, item] of value.entries()) check(item, `${path}/${index}`);
  }

  #isTooDeep(path: string, depth: number): boolean {
    if (depth < LIMITS.depth) return false;
    this.#fail(path, 'too_deep', `They go ${LIMITS.depth} deep at most`);
    return true;
  }

  #fail(path: string, code: string, message: string): void {
    // Enough to work on, and a small answer to a big mistake.
    if (this.findings.length < 50) this.findings.push({ severity: 'error', code, message, path });
  }
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** As a JSON pointer wants it. */
const escape = (key: string) => key.slice(0, 64).replaceAll('~', '~0').replaceAll('/', '~1');
