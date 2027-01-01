import { AUTOMATION_LIMITS as LIMITS } from '../api/limits.ts';
import { isLinked, isScript, type Action, type AutomationContent, type InputValues, type RunnableContent } from '../automations/content.ts';
import type { BlueprintBody } from '../automations/text.ts';
import { validateContent, type BlueprintHead, type BlueprintKind, type Finding } from '../automations/validate.ts';
import type { KnownDevice } from '../devices/known.ts';
import { InputReference, isOfTheKindAsked, mistakeIn, type BlueprintInput, type InputValue } from './inputs.ts';

/** A blueprint as it is used. */
export interface UsableBlueprint {
  /** Both undefined when its text can no longer be read. */
  head: BlueprintHead | undefined;
  body: BlueprintBody | undefined;
}
export type FindBlueprint = (id: string) => UsableBlueprint | undefined;

/** What was put in an input. */
export interface Chosen {
  input: BlueprintInput;
  value: InputValue;
  /** Where, for whoever wrote the automation. */
  path: string;
}

/** An automation once its blueprints have given their part: an ordinary one, checked and run as any other. */
export interface Expanded {
  /** Undefined when something is wrong. */
  content: RunnableContent | undefined;
  /** At their place in what was written. */
  findings: Finding[];
  /** Where something of `content` is in what was written: the input it comes from, or the action that stands for it. */
  placeOf: (path: string) => string;
  chosen: Chosen[];
  /** Every blueprint it uses, even one that is not there. */
  blueprints: Set<string>;
}

const asWritten = (path: string) => path;

/** Puts the inputs of a blueprint, and its rules, where it is used. `only`: leaves the other blueprints as they are. */
export function expand(content: AutomationContent, find: FindBlueprint, only?: string): Expanded {
  if (!isLinked(content) && (isScript(content) || !usesOne(content.actions))) {
    return { content, findings: [], placeOf: asWritten, chosen: [], blueprints: new Set() };
  }
  return new Expansion(find, only).run(content);
}

/** What is wrong with what was chosen, now that devices are known. */
export function checkChosen({ chosen }: Expanded, known: (device: string) => KnownDevice | undefined): Finding[] {
  return chosen
    .filter(({ input, value }) => !isOfTheKindAsked(input, value, known))
    .map(({ input, path }) => ({ severity: 'error', code: 'input_mismatch', message: `This is not what "${input.name}" asks for`, path }));
}

const usesOne = (actions: readonly Action[]): boolean =>
  actions.some((action) => 'blueprint' in action || branchesOf(action).some(({ actions: inner }) => usesOne(inner)));

/** The lists of actions inside an action, and where. */
function branchesOf(action: Action): { at: string; actions: Action[]; put: (actions: Action[]) => void }[] {
  const of = (holder: { actions: Action[] }, at: string) => ({ at: `${at}/actions`, actions: holder.actions, put: (actions: Action[]) => void (holder.actions = actions) });
  if ('repeat' in action) return [of(action, '')];
  if ('pick' in action) return action.pick.map((branch, index) => of(branch, `/pick/${index}`));
  if ('together' in action) return action.together.map((branch, index) => of(branch, `/together/${index}`));
  if (!('choose' in action)) return [];
  const branches = action.choose.map((branch, index) => of(branch, `/choose/${index}`));
  return action.else ? [...branches, { at: '/else', actions: action.else, put: (actions) => void (action.else = actions) }] : branches;
}

class Expansion {
  readonly #find: FindBlueprint;
  readonly #only: string | undefined;
  readonly #findings: Finding[] = [];
  readonly #chosen: Chosen[] = [];
  readonly #blueprints = new Set<string>();
  /** By place in the result. What is under one that is not there is under the same in what was written. */
  readonly #places = new Map<string, string>();
  /** Those of the result that an input or a blueprint gave: nothing under them was written. */
  readonly #given = new Set<string>();
  #actions = 0;
  #size = 0;

  constructor(find: FindBlueprint, only: string | undefined) {
    this.#find = find;
    this.#only = only;
  }

  run(written: AutomationContent): Expanded {
    const content = this.#build(written);
    const placeOf = (path: string) => this.#placeOf(path);
    // The rules were checked with their inputs, not with what is in them.
    if (content && this.#findings.length === 0) {
      this.#findings.push(...validateContent(content).map((finding) => ({ ...finding, path: placeOf(finding.path) })));
    }
    const isRight = this.#findings.length === 0;
    return { content: isRight ? content : undefined, findings: this.#findings, placeOf, chosen: this.#chosen, blueprints: this.#blueprints };
  }

  #build(written: AutomationContent): RunnableContent | undefined {
    if (!isLinked(written)) {
      if (isScript(written)) return written;
      const content = structuredClone<Extract<AutomationContent, { actions: Action[] }>>(written);
      return { ...content, actions: this.#list(content.actions, '/actions', '/actions') };
    }
    const { blueprint, with: values, allow_critical_unattended: accepted } = written;
    this.#given.add('');
    this.#places.set('', '');
    const body = this.#fill(blueprint, 'automation', values, '');
    return body && ({ ...body, ...(accepted !== undefined && { allow_critical_unattended: accepted }) } as unknown as RunnableContent);
  }

  /** `at` in the result, `from` in what was written. */
  #list(actions: Action[], at: string, from: string): Action[] {
    const result: Action[] = [];
    for (const [index, action] of actions.entries()) {
      const place = `${from}/${index}`;
      if ('blueprint' in action && (this.#only === undefined || this.#only === action.blueprint)) {
        const body = this.#fill(action.blueprint, 'actions', action.with, place, `${at}/`, result.length);
        for (const given of (body?.actions ?? []) as Action[]) {
          this.#given.add(`${at}/${result.length}`);
          this.#places.set(`${at}/${result.length}`, place);
          result.push(given);
        }
        continue;
      }
      if (!this.#count(1, 0, place)) return result;
      const target = `${at}/${result.length}`;
      this.#places.set(target, place);
      for (const branch of branchesOf(action)) branch.put(this.#list(branch.actions, `${target}${branch.at}`, `${place}${branch.at}`));
      result.push(action);
    }
    return result;
  }

  /**
   * The rules of a blueprint with its inputs in place. `list` and `offset`: where its actions go in the result, so that what comes
   * from an input can be told at that input.
   */
  #fill(id: string, kind: BlueprintKind, values: InputValues = {}, place: string, list = '/actions/', offset = 0): BlueprintBody | undefined {
    this.#blueprints.add(id);
    const found = this.#find(id);
    if (!found) return this.#fail(`${place}/blueprint`, 'unknown_blueprint', `No such blueprint: ${id}`);
    const { head, body } = found;
    if (!head || !body) return this.#fail(`${place}/blueprint`, 'invalid_blueprint', `The blueprint "${id}" can no longer be read`);
    if (head.kind !== kind) {
      const message = kind === 'automation' ? 'This blueprint is a block of actions: it goes in an action' : 'This blueprint is a whole automation: it cannot be an action';
      return this.#fail(`${place}/blueprint`, 'wrong_blueprint_kind', message);
    }
    const filled = new Map<string, InputValue>();
    const inputs = new Map(head.inputs.map((input) => [input.key, input]));
    for (const key of Object.keys(values)) {
      if (!inputs.has(key)) this.#fail(`${place}/with/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`, 'unknown_input', `This blueprint has no input "${key}"`);
    }
    for (const [key, input] of inputs) {
      const value = Object.hasOwn(values, key) ? values[key] : input.default;
      const path = `${place}/with/${key}`;
      const mistake = value === undefined ? { code: 'missing_input', message: `"${input.name}" is not filled in` } : mistakeIn(input, value);
      if (mistake) this.#fail(path, mistake.code, mistake.message);
      else {
        filled.set(key, value!);
        this.#chosen.push({ input, value: value!, path });
      }
    }
    if (filled.size < inputs.size) return undefined;

    let size = 0;
    const put = (node: unknown, path: string): unknown => {
      if (node instanceof InputReference) {
        const value = filled.get(node.key)!;
        const target = path.replace(/^\/actions\/(\d+)/, (_all, index: string) => `${list}${Number(index) + offset}`);
        this.#places.set(target, `${place}/with/${node.key}`);
        this.#given.add(target);
        size += String(value).length;
        return value;
      }
      size += typeof node === 'object' ? 2 : JSON.stringify(node).length;
      if (Array.isArray(node)) return node.map((item, index) => put(item, `${path}/${index}`));
      if (typeof node !== 'object' || node === null) return node;
      return Object.fromEntries(
        Object.entries(node).map(([key, value]) => {
          size += key.length + 2;
          return [key, put(value, `${path}/${key}`)];
        }),
      );
    };
    const result = put(body, '') as BlueprintBody;
    return this.#count(kind === 'actions' ? (result.actions as Action[]).length : 0, size, place) ? result : undefined;
  }

  /** Many uses of a long blueprint must stay as small as what someone could write. */
  #count(actions: number, size: number, place: string): boolean {
    this.#actions += actions;
    this.#size += size;
    if (this.#actions > LIMITS.actions) this.#fail(place, 'too_many', `With its blueprints, it has more than ${LIMITS.actions} actions`);
    else if (this.#size > LIMITS.textBytes) this.#fail(place, 'text_too_long', `With its blueprints, it takes more than ${LIMITS.textBytes / 1024} KB`);
    else return true;
    return false;
  }

  #placeOf(path: string): string {
    for (let end = path.length; end >= 0; end = path.lastIndexOf('/', end - 1)) {
      const parent = path.slice(0, end);
      const place = this.#places.get(parent);
      if (place !== undefined) return this.#given.has(parent) ? place : `${place}${path.slice(end)}`;
      if (end === 0) break;
    }
    return path;
  }

  #fail(path: string, code: string, message: string): undefined {
    if (this.#findings.length < 50 && !this.#findings.some((known) => known.path === path && known.code === code)) this.#findings.push({ severity: 'error', code, message, path });
    return undefined;
  }
}
