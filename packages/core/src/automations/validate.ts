import { Script } from 'node:vm';
import type { Problem } from '../api/errors.ts';
import { AUTOMATION_LIMITS as LIMITS, BLUEPRINT_LIMITS } from '../api/limits.ts';
import { INPUT_TYPES, InputReference, mistakeIn, type BlueprintInput, type InputType } from '../blueprints/inputs.ts';
import { ATTRIBUTE_KINDS, CAPABILITY_KINDS } from '../blueprints/kinds.ts';
import { parseDuration, parseTarget, parseTime } from './content.ts';

/** A problem before anyone looked for its place in the text. */
export type Finding = Omit<Problem, 'line' | 'column'> & { /** Of the script, from its first line. */ scriptLine?: number };

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const TOP_KEYS = ['when_running', 'triggers', 'conditions', 'allow_critical_unattended', 'actions', 'uses', 'script', 'blueprint', 'with'];
/** What each type of input takes besides `name`, `description` and `type`. */
const INPUT_KEYS: Record<InputType, readonly string[]> = {
  device: ['integration', 'has'],
  capability: ['kind', 'unit'],
  attribute: ['kind', 'unit'],
  automation: [],
  number: ['default', 'min', 'max', 'step', 'unit'],
  duration: ['default', 'min', 'max'],
  time: ['default'],
  text: ['default', 'max_length'],
  boolean: ['default'],
  choice: ['default', 'options'],
};
const INPUT_KEY = /^[a-z][a-z0-9_]{0,39}$/;
export const BLUEPRINT_KINDS = ['automation', 'actions'] as const;
export type BlueprintKind = (typeof BLUEPRINT_KINDS)[number];

/** What a blueprint says of itself. */
export interface BlueprintHead {
  kind: BlueprintKind;
  name: string;
  description: string | null;
  author: string | null;
  inputs: BlueprintInput[];
}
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
  blueprint: ['with'],
};
const ID = /^[a-z0-9_]{1,80}$/;

type Json = Record<string, unknown>;

/** Checks the shape of a content, whatever it is, and finds everything wrong at once. Knows nothing of devices. */
export function validateContent(content: unknown): Finding[] {
  const validator = new Validator();
  validator.content(content);
  return validator.findings;
}

/** The same for a blueprint, where a reference to an input may stand for a value. The head is undefined when it says too little of itself. */
export function validateBlueprint(content: unknown): { findings: Finding[]; head: BlueprintHead | undefined } {
  const validator = new Validator();
  const head = validator.blueprint(content);
  return { findings: validator.findings, head };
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
  /** Of the blueprint being checked. Undefined elsewhere, where nothing refers to any. */
  #inputs: Map<string, BlueprintInput> | undefined;
  readonly #usedInputs = new Set<string>();
  #usesBlueprint = false;

  content(value: unknown): void {
    const content = this.#object(value, '', TOP_KEYS);
    if (!content) return;
    const { allow_critical_unattended: allowed, uses, script } = content;
    if (Array.isArray(allowed)) this.#list(allowed, '/allow_critical_unattended', 200, (item, path) => this.#target(item, path));
    else this.#boolean(allowed, '/allow_critical_unattended');
    if ('blueprint' in content) {
      this.#only(content, '', ['blueprint', 'with', 'allow_critical_unattended']);
      this.#link(content, '');
      this.#requireNames(allowed);
      return;
    }
    if ('with' in content) this.#fail('/with', 'unknown_key', '"with" only goes with "blueprint"');
    this.#starts(content);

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
    this.#requireNames(allowed);
  }

  /** What was accepted for one version of a blueprint must not be accepted for the next, which may drive something else. */
  #requireNames(allowed: unknown): void {
    if (allowed !== true || !this.#usesBlueprint) return;
    this.#fail('/allow_critical_unattended', 'accept_by_name', 'With a blueprint, list what you accept: allow_critical_unattended: [box.lock]');
  }

  #starts({ when_running: mode, triggers, conditions }: Json): void {
    this.#oneOf(mode, '/when_running', ['ignore', 'restart']);
    if (triggers !== undefined) {
      this.#list(triggers, '/triggers', LIMITS.triggers, (item, path) => this.#trigger(item, path));
      const buttons = Array.isArray(triggers) ? triggers.flatMap((item, index) => (isObject(item) && 'button' in item ? [index] : [])) : [];
      if (buttons[1] !== undefined) this.#fail(`/triggers/${buttons[1]}`, 'too_many', 'There is one button at most');
    }
    if (conditions !== undefined) this.#list(conditions, '/conditions', LIMITS.conditions, (item, path) => this.#condition(item, path, 0));
  }

  /** Which blueprint, and what is put in its inputs: whether that suits them is not known here. */
  #link({ blueprint, with: values }: Json, path: string): void {
    this.#usesBlueprint = true;
    this.#id(blueprint, `${path}/blueprint`);
    if (values === undefined) return;
    if (!isObject(values)) {
      this.#fail(`${path}/with`, 'invalid_value', 'It takes a value for each input');
      return;
    }
    if (Object.keys(values).length > BLUEPRINT_LIMITS.inputs) this.#fail(`${path}/with`, 'too_many', `It holds ${BLUEPRINT_LIMITS.inputs} at most`);
    else for (const [key, value] of Object.entries(values)) this.#scalar(value, `${path}/with/${escape(key)}`);
  }

  // --- Blueprints

  blueprint(value: unknown): BlueprintHead | undefined {
    if (!isObject(value) || !('blueprint' in value)) {
      this.#fail('', 'missing_key', 'A blueprint needs "blueprint": its name, its kind and its inputs');
      return undefined;
    }
    for (const key of ['script', 'uses']) {
      if (key in value) this.#fail(`/${key}`, 'blueprint_script', 'A blueprint is made of rules: it cannot hold a script');
    }
    if ('allow_critical_unattended' in value) {
      const message = 'Only the person who uses a blueprint may accept that nobody confirms something critical: take this out';
      this.#fail('/allow_critical_unattended', 'blueprint_acknowledges', message);
    }
    // Told above, in words of their own.
    const told = new Set(['script', 'uses', 'allow_critical_unattended']);
    const rest: Json = Object.fromEntries(Object.entries(value).filter(([key]) => !told.has(key)));
    const head = this.#head(value.blueprint);
    // Whatever is wrong with the head, the rest is read with the inputs that are right.
    this.#inputs = new Map(head.inputs.map((input) => [input.key, input]));
    const isAutomation = head.kind !== 'actions';
    this.#object(rest, '', isAutomation ? ['blueprint', 'when_running', 'triggers', 'conditions', 'actions'] : ['blueprint', 'actions']);
    if (isAutomation) this.#starts(rest);
    if (rest.actions === undefined) this.#fail('', 'missing_key', 'It needs "actions"');
    else this.#actionList(rest.actions, '/actions', 0);
    for (const { key } of head.inputs) {
      if (!this.#usedInputs.has(key)) this.#fail(`/blueprint/inputs/${key}`, 'unused_input', `Nothing uses the input "${key}"`, 'warning');
    }
    return head.kind && head.name !== '' ? { ...head, kind: head.kind } : undefined;
  }

  #head(value: unknown): Omit<BlueprintHead, 'kind'> & { kind: BlueprintKind | undefined } {
    const at = '/blueprint';
    const { name, description, kind, author, inputs = {} } = this.#object(value, at, ['name', 'kind', 'description', 'author', 'inputs']) ?? {};
    this.#text(name, `${at}/name`, BLUEPRINT_LIMITS.nameLength);
    this.#oneOf(kind, `${at}/kind`, BLUEPRINT_KINDS, true);
    if (description !== undefined) this.#text(description, `${at}/description`, BLUEPRINT_LIMITS.descriptionLength);
    if (author !== undefined) this.#text(author, `${at}/author`, BLUEPRINT_LIMITS.authorLength);
    const found: BlueprintInput[] = [];
    if (!isObject(inputs)) this.#fail(`${at}/inputs`, 'invalid_value', 'It takes inputs by key');
    else if (Object.keys(inputs).length > BLUEPRINT_LIMITS.inputs) this.#fail(`${at}/inputs`, 'too_many', `It holds ${BLUEPRINT_LIMITS.inputs} at most`);
    else {
      for (const [key, input] of Object.entries(inputs)) {
        const path = `${at}/inputs/${escape(key)}`;
        if (!INPUT_KEY.test(key)) this.#fail(path, 'invalid_value', 'The key of an input starts with a lower case letter, then letters, digits and underscores: 40 at most');
        else found.push(...this.#input(key, input, path));
      }
    }
    return {
      name: typeof name === 'string' ? name.trim() : '',
      description: typeof description === 'string' ? description.trim() : null,
      kind: BLUEPRINT_KINDS.find((known) => known === kind),
      author: typeof author === 'string' ? author.trim() : null,
      inputs: found,
    };
  }

  /** Nothing when its type is not known; otherwise what of it is right, so that its uses can be checked. */
  #input(key: string, value: unknown, path: string): BlueprintInput[] {
    const all = this.#object(value, path, ['name', 'type', 'description', ...new Set(Object.values(INPUT_KEYS).flat())]);
    if (!all) return [];
    const { name, description } = all;
    const type = INPUT_TYPES.find((known) => known === all.type);
    this.#text(name, `${path}/name`, BLUEPRINT_LIMITS.nameLength);
    if (description !== undefined) this.#text(description, `${path}/description`, BLUEPRINT_LIMITS.inputDescriptionLength);
    if (!type) {
      this.#fail(`${path}/type`, 'invalid_value', `It takes ${INPUT_TYPES.join(', ')}`);
      return [];
    }
    for (const own of Object.keys(all)) {
      if (!['name', 'type', 'description', ...INPUT_KEYS[type]].includes(own)) this.#fail(`${path}/${own}`, 'unknown_key', `"${own}" does not go with an input of type ${type}`);
    }
    const input: BlueprintInput = { key, type, name: typeof name === 'string' ? name.trim() : key, ...(typeof description === 'string' && { description: description.trim() }) };
    const before = this.findings.length;
    this.#inputBounds(input, all, path);
    if (this.findings.length === before && 'default' in all && INPUT_KEYS[type].includes('default')) {
      const mistake = mistakeIn(input, all.default);
      if (mistake) this.#fail(`${path}/default`, mistake.code, mistake.message);
      else input.default = all.default as NonNullable<BlueprintInput['default']>;
    }
    return [input];
  }

  /** What limits an input, written to it once right. */
  #inputBounds(input: BlueprintInput, all: Json, path: string): void {
    const { type } = input;
    const { integration, has, kind, unit, min, max, step, max_length: maxLength, options } = all;
    const isRight = (key: string, check: (value: unknown, at: string) => void): boolean => {
      if (all[key] === undefined) return false;
      const before = this.findings.length;
      check(all[key], `${path}/${key}`);
      return this.findings.length === before;
    };
    const positive = (value: unknown, at: string) => {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) this.#fail(at, 'invalid_value', 'It takes a number above 0');
    };
    if (isRight('unit', (value, at) => this.#text(value, at, 16)) && 'unit' in all) input.unit = unit as string;
    switch (type) {
      case 'device':
        if (isRight('integration', (value, at) => this.#id(value, at))) input.integration = integration as string;
        if (isRight('has', (value, at) => this.#oneOf(value, at, CAPABILITY_KINDS))) input.has = has as NonNullable<BlueprintInput['has']>;
        break;
      case 'capability':
      case 'attribute': {
        const known = type === 'capability' ? CAPABILITY_KINDS : ATTRIBUTE_KINDS;
        const check = (value: unknown, at: string) =>
          Array.isArray(value) ? this.#list(value, at, known.length, (item, place) => this.#oneOf(item, place, known, true)) : this.#oneOf(value, at, known);
        if (isRight('kind', check)) input.kinds = [kind].flat() as NonNullable<BlueprintInput['kinds']>;
        break;
      }
      case 'number':
        if (isRight('min', (value, at) => this.#number(value, at))) input.min = min as number;
        if (isRight('max', (value, at) => this.#number(value, at))) input.max = max as number;
        if (isRight('step', positive)) input.step = step as number;
        if (input.min !== undefined && input.max !== undefined && input.min > input.max) this.#fail(`${path}/max`, 'invalid_value', '"min" is above "max"');
        break;
      case 'duration':
        if (isRight('min', (value, at) => this.#moment(value, at, 0, LIMITS.longestWaitMs))) input.shortest = min as string;
        if (isRight('max', (value, at) => this.#moment(value, at, 0, LIMITS.longestWaitMs))) input.longest = max as string;
        if ((parseDuration(min) ?? 0) > (parseDuration(max) ?? Infinity)) this.#fail(`${path}/max`, 'invalid_value', '"min" is above "max"');
        break;
      case 'text':
        if (maxLength === undefined) break;
        if (Number.isInteger(maxLength) && Number(maxLength) >= 1 && Number(maxLength) <= BLUEPRINT_LIMITS.textLength) input.maxLength = Number(maxLength);
        else this.#fail(`${path}/max_length`, 'invalid_value', `It takes a number from 1 to ${BLUEPRINT_LIMITS.textLength}`);
        break;
      case 'choice': {
        const found: NonNullable<BlueprintInput['options']> = [];
        if (this.#has(all, path, 'options')) {
          this.#list(options, `${path}/options`, BLUEPRINT_LIMITS.options, (item, at) => {
            const { value, label } = isObject(item) ? (this.#object(item, at, ['value', 'label']) ?? {}) : { value: item, label: undefined };
            const before = this.findings.length;
            this.#scalar(value, at);
            if (typeof value === 'string') this.#text(value, at, BLUEPRINT_LIMITS.textLength);
            if (label !== undefined) this.#text(label, `${at}/label`, BLUEPRINT_LIMITS.nameLength);
            if (found.some((other) => other.value === value)) this.#fail(at, 'invalid_value', 'This choice is there twice');
            if (this.findings.length === before) found.push({ value: value as string, label: typeof label === 'string' ? label : String(value) });
          });
        }
        input.options = found;
        break;
      }
      default:
    }
  }

  /**
   * Whether a reference to an input stands here, once it was checked against what the place takes. A choice goes wherever each of
   * its values does.
   */
  #isInput(value: unknown, path: string, types: readonly InputType[], suits: (option: unknown) => boolean = () => true): boolean {
    if (!(value instanceof InputReference)) return false;
    const input = this.#inputs?.get(value.key);
    if (!input) {
      this.#fail(path, 'unknown_input', `There is no input "${value.key.slice(0, 64)}"`);
      return true;
    }
    this.#usedInputs.add(input.key);
    if (types.includes(input.type)) return true;
    if (input.type === 'choice' && !types.some((type) => type === 'device' || type === 'capability' || type === 'attribute')) {
      if (input.options?.every((option) => suits(option.value))) return true;
      this.#fail(path, 'input_mismatch', `A choice of the input "${input.key}" does not go here`);
    } else this.#fail(path, 'input_mismatch', `The input "${input.key}" is a ${input.type}: this takes ${types.join(' or ') || 'none'}`);
    return true;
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
    const trigger = this.#object(value, path, ['button', 'time', 'days', 'capability', 'attribute', ...COMPARISON, 'changes', 'device', 'becomes', 'automation', 'ends']);
    if (!trigger) return;
    const kind = this.#kindOf(trigger, path, ['time', 'capability', 'attribute', 'device', 'automation', 'button'], 'trigger');
    switch (kind) {
      case 'button': {
        const { button } = trigger;
        this.#only(trigger, path, ['button']);
        if (typeof button === 'string' || button instanceof InputReference) this.#text(button, `${path}/button`, LIMITS.buttonLength);
        else if (button !== true) this.#fail(`${path}/button`, 'invalid_value', `It takes true, or a text of ${LIMITS.buttonLength} characters at most`);
        break;
      }
      case 'time':
        this.#only(trigger, path, ['time', 'days']);
        this.#time(trigger.time, `${path}/time`);
        if ('days' in trigger) this.#days(trigger.days, `${path}/days`);
        break;
      case 'capability':
      case 'attribute':
        this.#target(trigger[kind], `${path}/${kind}`, kind);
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
        this.#id(trigger.device, `${path}/device`, 'device');
        this.#oneOf(trigger.becomes, `${path}/becomes`, ['available', 'unavailable'], true);
        break;
      case 'automation':
        this.#only(trigger, path, ['automation', 'ends']);
        this.#id(trigger.automation, `${path}/automation`, 'automation');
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
        this.#target(condition[kind], `${path}/${kind}`, kind);
        this.#comparison(condition, path);
        break;
      case 'device':
        this.#only(condition, path, ['device', 'is']);
        this.#id(condition.device, `${path}/device`, 'device');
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
    if (kind === 'blueprint') {
      if (this.#inputs) this.#fail(`${path}/blueprint`, 'nested_blueprint', 'A blueprint cannot use another one');
      else {
        // Its actions take its place: nothing would show a note.
        this.#only(action, path, [kind, ...ACTIONS[kind]!]);
        this.#link(action, path);
      }
      return;
    }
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
        this.#target(main, at, 'capability', true);
        if (this.#has(action, path, 'to')) this.#drawn(action.to, `${path}/to`, 'number', (to, place) => this.#scalar(to, place));
        if ('over' in action) this.#duration(action.over, `${path}/over`, LIMITS.shortestWaitMs, LIMITS.longestMoveMs);
        break;
      case 'act':
        this.#target(main, at, 'capability', true);
        if ('for' in action) this.#duration(action.for, `${path}/for`, 1, LIMITS.longestMoveMs);
        break;
      case 'play':
        this.#target(main, at, 'capability', true);
        this.#pattern(action, path);
        break;
      case 'end_pattern':
        this.#target(main, at, 'capability', true);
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
            const suits = (count: unknown) => Number.isInteger(count) && Number(count) >= 1 && Number(count) <= LIMITS.repeats;
            if (this.#isInput(times, place, ['number'], suits) || suits(times)) return;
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
          const suits = (value: unknown) => typeof value === 'number' && value > 0 && value <= 1_000_000;
          if (weight === undefined || this.#isInput(weight, `${place}/weight`, ['number'], suits) || suits(weight)) return;
          this.#fail(`${place}/weight`, 'invalid_value', 'A weight is a number above 0');
        });
        break;
      case 'together':
        branches(main, [], LIMITS.branches);
        break;
      case 'start_automation':
      case 'stop_automation':
        this.#id(main, at, 'automation');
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
      if (action.loop !== true && !(action.loop instanceof InputReference)) this.#fail(`${path}/for`, 'invalid_value', '"for" only goes with "loop: true": otherwise it lasts what it lasts');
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
    if (this.#isInput(value, path, ['duration'], (option) => isWithin(parseDuration(option), min, max))) return;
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
    if (between.some((bound) => bound instanceof InputReference)) return;
    const [low, high] = between.map((bound) => (of === 'number' ? Number(bound) : parseDuration(bound)!));
    if (low! > high!) this.#fail(`${path}/between`, 'invalid_value', 'The first bound is above the second');
  }

  #scalar(value: unknown, path: string): void {
    if (this.#isInput(value, path, ['number', 'boolean', 'text'])) return;
    if (typeof value === 'number') this.#number(value, path);
    else if (typeof value !== 'boolean' && typeof value !== 'string') this.#fail(path, 'invalid_value', 'It takes a number, a text, true or false');
  }

  #number(value: unknown, path: string): void {
    if (this.#isInput(value, path, ['number'], (option) => typeof option === 'number')) return;
    if (typeof value !== 'number' || !Number.isFinite(value)) this.#fail(path, 'invalid_value', 'It takes a number');
  }

  #boolean(value: unknown, path: string): void {
    if (this.#isInput(value, path, ['boolean'], (option) => typeof option === 'boolean')) return;
    if (value !== undefined && typeof value !== 'boolean') this.#fail(path, 'invalid_value', 'It takes true or false');
  }

  #text(value: unknown, path: string, max: number): void {
    const suits = (text: unknown) => typeof text === 'string' && text.trim() !== '' && text.length <= max;
    if (this.#isInput(value, path, ['text'], suits)) return;
    if (!suits(value)) {
      this.#fail(path, 'invalid_value', `It takes a text of ${max} characters at most`);
    }
  }

  #oneOf(value: unknown, path: string, options: readonly string[], isRequired = false): void {
    if (value === undefined && !isRequired) return;
    if (this.#isInput(value, path, [], (option) => typeof option === 'string' && options.includes(option))) return;
    if (typeof value !== 'string' || !options.includes(value)) this.#fail(path, 'invalid_value', `It takes ${options.join(' or ')}`);
  }

  #time(value: unknown, path: string): void {
    if (this.#isInput(value, path, ['time'], (option) => parseTime(option) !== undefined)) return;
    if (parseTime(value) === undefined) this.#fail(path, 'invalid_time', 'It takes a time of day such as "07:30"');
  }

  #days(value: unknown, path: string): void {
    this.#list(value, path, DAYS.length, (day, at) => this.#oneOf(day, at, DAYS, true));
    if (Array.isArray(value) && new Set(value).size !== value.length) this.#fail(path, 'invalid_value', 'A day is there twice');
  }

  /** `drives`: it is written to. */
  #target(value: unknown, path: string, type: 'capability' | 'attribute' = 'capability', drives = false): void {
    if (this.#isInput(value, path, [type])) {
      const input = this.#inputs?.get((value as InputReference).key);
      if (input?.type === 'capability' && drives) input.drives = true;
      return;
    }
    if (this.#isFixed(path)) return;
    if (!parseTarget(value)) this.#fail(path, 'invalid_target', 'It takes a device and a key: living_room_box.level');
  }

  /** `type`: what it is the id of, where a blueprint takes it from an input. */
  #id(value: unknown, path: string, type?: 'device' | 'automation'): void {
    if (this.#isInput(value, path, type ? [type] : [], () => false)) return;
    if (type && this.#isFixed(path)) return;
    if (typeof value !== 'string' || !ID.test(value)) this.#fail(path, 'invalid_target', 'It takes an id: living_room_box');
  }

  /** Only the person who uses a blueprint says what it drives and looks at: its author knows none of their devices. */
  #isFixed(path: string): boolean {
    if (!this.#inputs) return false;
    this.#fail(path, 'fixed_reference', 'A blueprint names no device and no automation of its own: use "!input" with one of its inputs');
    return true;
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

  #fail(path: string, code: string, message: string, severity: Finding['severity'] = 'error'): void {
    // Enough to work on, and a small answer to a big mistake.
    if (this.findings.length < 50) this.findings.push({ severity, code, message, path });
  }
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof InputReference);
}

const isWithin = (value: number | undefined, min: number, max: number) => value !== undefined && value >= min && value <= max;

/** As a JSON pointer wants it. */
const escape = (key: string) => key.slice(0, 64).replaceAll('~', '~0').replaceAll('/', '~1');
