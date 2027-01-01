/**
 * Editing the content of an automation. Places are JSON pointers, as in the problems of the server. Nothing is
 * changed in place, and what is not touched stays as it came, known to this version or not.
 */
export type Json = unknown;
type Fields = Record<string, Json>;

export const isFields = (value: Json): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

const decode = (part: string) => part.replaceAll('~1', '/').replaceAll('~0', '~');
export const encode = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1');
const partsOf = (path: string) => path.split('/').slice(1).map(decode);

export function read(content: Json, path: string): Json {
  let value = content;
  for (const part of partsOf(path)) {
    if (Array.isArray(value)) value = value[Number(part)] as Json;
    else value = isFields(value) ? value[part] : undefined;
  }
  return value;
}

/** Empty when it is not a text. */
export function textAt(content: Json, path: string): string {
  const value = read(content, path);
  return typeof value === 'string' ? value : '';
}

/** Changes what is at a place. Undefined takes the key away. */
export function write<Content>(content: Content, path: string, value: Json): Content {
  return change(content, partsOf(path), () => value) as Content;
}

function change(node: Json, [part, ...rest]: string[], make: (before: Json) => Json): Json {
  if (part === undefined) return make(node);
  if (Array.isArray(node)) return node.map((item: Json, index) => (index === Number(part) ? change(item, rest, make) : item));
  if (!isFields(node)) return node;
  const value = change(node[part], rest, make);
  if (value !== undefined) return { ...node, [part]: value };
  return Object.fromEntries(Object.entries(node).filter(([key]) => key !== part));
}

const listAt = (content: Json, list: string): Json[] => {
  const items = read(content, list);
  return Array.isArray(items) ? items : [];
};

/** The list is made if there is none. */
export function insert<Content>(content: Content, list: string, index: number, item: Json): Content {
  return write(content, list, listAt(content, list).toSpliced(index, 0, item));
}

/** Where an item is: its list, and its place there. */
export function split(path: string): { list: string; index: number } {
  const at = path.lastIndexOf('/');
  return { list: path.slice(0, at), index: Number(path.slice(at + 1)) };
}

/** Lists that mean nothing once empty, unlike those an action needs. */
const OPTIONAL_LIST = /^\/(?:triggers|conditions)$|\/else$/;

export function remove<Content>(content: Content, path: string): Content {
  const { list, index } = split(path);
  const left = listAt(content, list).toSpliced(index, 1);
  return write(content, list, left.length === 0 && OPTIONAL_LIST.test(list) ? undefined : left);
}

export function duplicate<Content>(content: Content, path: string): Content {
  const { list, index } = split(path);
  return insert(content, list, index + 1, structuredClone(read(content, path)));
}

/** The lists of actions inside an action, in the order they are read. */
export function innerLists(action: Json, path: string): string[] {
  if (!isFields(action)) return [];
  const branches = ['choose', 'pick', 'together'].flatMap((key) =>
    (Array.isArray(action[key]) ? action[key] : []).map((_branch, index) => `${path}/${key}/${index}/actions`),
  );
  return [...('repeat' in action ? [`${path}/actions`] : []), ...branches, ...('else' in action ? [`${path}/else`] : [])];
}

/** Every place an action can be put, in the order they are read. */
function* slotsOf(content: Json, list = '/actions'): Generator<string> {
  const actions = listAt(content, list);
  for (const [index, action] of actions.entries()) {
    yield `${list}/${index}`;
    for (const inner of innerLists(action, `${list}/${index}`)) yield* slotsOf(content, inner);
  }
  yield `${list}/${actions.length}`;
}

/**
 * One place up or down in its list. An action also goes into the lists it meets and out of them again, so that everywhere can be
 * reached. Undefined at the ends.
 */
export function move<Content>(content: Content, path: string, by: -1 | 1): { content: Content; path: string } | undefined {
  const { list, index } = split(path);
  const item = read(content, path);
  const without = write(content, list, listAt(content, list).toSpliced(index, 1));
  const slots = /\/(?:actions|else)$/.test(list) ? [...slotsOf(without)] : listAt(content, list).map((_item, at) => `${list}/${at}`);
  const next = slots[slots.indexOf(path) + by];
  if (next === undefined) return undefined;
  const target = split(next);
  return { content: insert(without, target.list, target.index, item), path: next };
}

export const ACTION_KINDS = [
  'set',
  'play',
  'end_pattern',
  'act',
  'wait',
  'wait_until',
  'repeat',
  'choose',
  'pick',
  'together',
  'start_automation',
  'stop_automation',
  'finish',
  'blueprint',
] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

export const kindOf = (action: Json): ActionKind | undefined => ACTION_KINDS.find((kind) => isFields(action) && kind in action);

export const CONDITION_KINDS = ['attribute', 'capability', 'device', 'time', 'all', 'any', 'not'] as const;
export type ConditionKind = (typeof CONDITION_KINDS)[number];

export function conditionKindOf(condition: Json): ConditionKind | undefined {
  if (!isFields(condition)) return undefined;
  if (['after', 'before', 'days'].some((key) => key in condition)) return 'time';
  return CONDITION_KINDS.find((kind) => kind in condition);
}

export const TRIGGER_KINDS = ['time', 'attribute', 'capability', 'device', 'automation', 'button'] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];

export const triggerKindOf = (trigger: Json): TriggerKind | undefined => TRIGGER_KINDS.find((kind) => isFields(trigger) && kind in trigger);

/** What is still to choose is empty, which the server refuses: nothing is ever chosen for someone. */
export function newCondition(kind: ConditionKind): Fields {
  switch (kind) {
    case 'attribute':
    case 'capability':
      return { [kind]: '', is: true };
    case 'device':
      return { device: '', is: 'available' };
    case 'time':
      return { after: '20:00', before: '08:00' };
    case 'all':
    case 'any':
      return { [kind]: [newCondition('attribute')] };
    case 'not':
      return { not: newCondition('attribute') };
  }
}

export function newTrigger(kind: TriggerKind): Fields {
  switch (kind) {
    case 'time':
      return { time: '20:00' };
    case 'attribute':
    case 'capability':
      return { [kind]: '', changes: true };
    case 'device':
      return { device: '', becomes: 'available' };
    case 'automation':
      return { automation: '', ends: 'completed' };
    case 'button':
      return { button: true };
  }
}

export function newAction(kind: ActionKind): Fields {
  switch (kind) {
    case 'set':
      return { set: '', to: 0 };
    case 'play':
      return { play: '', points: [{ at: '0s', value: 0 }, { at: '1s', value: 0 }], loop: true, for: '30s' };
    case 'wait':
      return { wait: '5s' };
    case 'wait_until':
      return { wait_until: newCondition('attribute') };
    case 'repeat':
      return { repeat: 2, actions: [] };
    case 'choose':
      return { choose: [{ if: newCondition('attribute'), actions: [] }] };
    case 'pick':
    case 'together':
      return { [kind]: [{ actions: [] }, { actions: [] }] };
    case 'finish':
      return { finish: 'safe' };
    case 'blueprint':
      return { blueprint: '', with: {} };
    default:
      return { [kind]: '' };
  }
}

/** Made from a blueprint: only what is put in its inputs is there. */
export const isLinked = (content: Json): content is Fields & { blueprint: string } => isFields(content) && typeof content.blueprint === 'string';

/** Whether anything in it comes from a blueprint. */
export function usesBlueprint(content: Json, list = '/actions'): boolean {
  return (
    isLinked(content) ||
    listAt(content, list).some((action, index) => kindOf(action) === 'blueprint' || innerLists(action, `${list}/${index}`).some((inner) => usesBlueprint(content, inner)))
  );
}

export const isRange = (value: Json): value is { between: [Json, Json] } =>
  isFields(value) && Array.isArray(value.between) && value.between.length === 2;
