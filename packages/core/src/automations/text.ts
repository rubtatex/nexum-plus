import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import type * as Yaml from 'yaml';
import type { Document, Node, Pair, YAMLMap, YAMLSeq } from 'yaml';
import type { Problem } from '../api/errors.ts';
import { AUTOMATION_LIMITS } from '../api/limits.ts';
import { InputReference } from '../blueprints/inputs.ts';
import type { AutomationContent } from './content.ts';
import { validateBlueprint, validateContent, type BlueprintHead, type Finding } from './validate.ts';

type Library = typeof Yaml;
let loaded: Library | undefined;
/** Loaded when there is a first automation. */
const yaml = (): Library => (loaded ??= createRequire(import.meta.url)('yaml') as Library);

export interface ReadText {
  /** Undefined unless its shape is right. */
  content: AutomationContent | undefined;
  problems: Problem[];
  /** Gives a finding its place in the text. */
  locate: (finding: Finding) => Problem;
  /** The line of the text the script starts at. 1 when it has none of its own. */
  scriptLine: number;
}

const OPTIONS = { version: '1.2', schema: 'core', strict: true, uniqueKeys: true, merge: false, prettyErrors: false } as const;

/** The one tag there is, in a blueprint only. */
const INPUT_TAG = '!input';
const customTags = [{ tag: INPUT_TAG, resolve: (key: string) => new InputReference(key) }];

/** For a content that has no text. */
export function withoutPlace({ severity, code, message, path }: Finding): Problem {
  return { severity, code, message, path, line: null, column: null };
}

/** Reads a text. What is wrong is in `problems`, with its line; nothing is thrown. */
export function readText(text: string): ReadText {
  const { value, problems, locate, scriptLine } = parse(text, false);
  if (problems.length === 0) problems.push(...validateContent(value).map(locate));
  return { content: problems.length === 0 ? (value as AutomationContent) : undefined, problems, locate, scriptLine };
}

/** The rules of a blueprint, where an `InputReference` may stand for a value. */
export type BlueprintBody = Record<string, unknown>;

export interface ReadBlueprint {
  /** What it says of itself, as far as it can be read. */
  head: BlueprintHead | undefined;
  /** Undefined when something is wrong with it. */
  body: BlueprintBody | undefined;
  problems: Problem[];
}

export function readBlueprint(text: string): ReadBlueprint {
  const { value, problems, locate } = parse(text, true);
  if (problems.length > 0) return { head: undefined, body: undefined, problems };
  const { head, findings } = validateBlueprint(value);
  const isRight = head !== undefined && !findings.some(({ severity }) => severity === 'error');
  const rest: unknown = isRight && Object.fromEntries(Object.entries(value as object).filter(([key]) => key !== 'blueprint'));
  const body = isRight ? (rest as BlueprintBody) : undefined;
  return { head, body, problems: findings.map(locate) };
}

function parse(text: string, isBlueprint: boolean): Omit<ReadText, 'content'> & { value: unknown } {
  const nowhere = { value: undefined, locate: withoutPlace, scriptLine: 1 };
  const refuse = (code: string, message: string, line: number | null = null, column: number | null = null) => ({
    ...nowhere,
    problems: [{ severity: 'error' as const, code, message, path: '', line, column }],
  });
  const { textBytes } = AUTOMATION_LIMITS;
  if (Buffer.byteLength(text) > textBytes) return refuse('text_too_long', `The text takes at most ${textBytes / 1024} KB`);

  const { LineCounter, parseDocument, isAlias, isNode, visit } = yaml();
  const lines = new LineCounter();
  try {
    const document = parseDocument(text, { ...OPTIONS, ...(isBlueprint && { customTags }), lineCounter: lines });
    const placeOf = (offset: number) => {
      const { line, col } = lines.linePos(offset);
      return [Math.max(1, line), Math.max(1, col)] as const;
    };
    const mistake = document.errors[0] ?? document.warnings[0];
    if (mistake) {
      const [message] = mistake.message.split('\n');
      return refuse('yaml_syntax', message!, ...placeOf(mistake.pos[0]));
    }
    const hasStrangeTag = ({ tag }: Node) => tag?.startsWith('!') === true && !(isBlueprint && tag === INPUT_TAG);
    // They could make a small text immense, or stand for something a reader does not see.
    let special: Node | undefined;
    visit(document, (_key, node) => {
      if (!isAlias(node) && !(isNode(node) && ('anchor' in node && node.anchor)) && !(isNode(node) && hasStrangeTag(node))) return undefined;
      special = node;
      return visit.BREAK;
    });
    const message = isBlueprint ? 'Anchors, aliases and tags other than !input are not used here' : 'Anchors, aliases and tags are not used here';
    if (special) return refuse('yaml_unsupported', message, ...placeOf(special.range?.[0] ?? 0));

    const script = scriptNode(document, yaml());
    const isBlock = script?.type === 'BLOCK_LITERAL' || script?.type === 'BLOCK_FOLDED';
    // The first line of a block is the one after its `|`.
    const scriptLine = script?.range ? placeOf(script.range[0])[0] + (isBlock ? 1 : 0) : 1;
    const locate = ({ scriptLine: inScript, ...finding }: Finding): Problem => {
      if (inScript !== undefined && isBlock) return { ...finding, line: scriptLine + inScript - 1, column: 1 };
      const offset = offsetOf(document, finding.path, yaml());
      if (offset === undefined) return { ...finding, line: null, column: null };
      const [line, column] = placeOf(offset);
      return { ...finding, line, column };
    };
    const value = document.toJS() as unknown;
    return { value, problems: [] as Problem[], locate, scriptLine };
  } catch (error) {
    if (!(error instanceof RangeError || error instanceof ReferenceError)) throw error;
    return refuse('too_deep', 'The text is nested too deep');
  }
}

/**
 * The text of a content whose shape is right. What did not change keeps its comments and its looks from
 * `previous`: an editor that only knows the content must not undo what someone wrote by hand.
 */
export function writeText(content: AutomationContent, previous?: string): string {
  const { Document, parseDocument } = yaml();
  const style = { lineWidth: 0 };
  if (previous !== undefined) {
    const document = parseDocument(previous, OPTIONS);
    if (document.errors.length === 0 && document.contents) {
      document.contents = merge(document, document.contents, content, yaml()) as typeof document.contents;
      const text = document.toString(style);
      if (isDeepStrictEqual(readText(text).content, content)) return text;
    }
  }
  return new Document(content, OPTIONS).toString(style);
}

function merge(document: Document, node: Node, value: unknown, library: Library): Node {
  const { isMap, isScalar, isSeq } = library;
  if (isMap(node) && isPlain(value)) {
    const map = node as YAMLMap<Node, Node | null>;
    const keyOf = ({ key }: Pair<Node, Node | null>) => (isScalar(key) ? String(key.value) : '');
    map.items = map.items.filter((pair) => keyOf(pair) in value);
    for (const [key, next] of Object.entries(value)) {
      const pair = map.items.find((candidate) => keyOf(candidate) === key);
      if (pair) pair.value = pair.value ? merge(document, pair.value, next, library) : (document.createNode(next));
      else map.items.push(document.createPair(key, next));
    }
    return node;
  }
  if (isSeq(node) && Array.isArray(value)) {
    const seq = node as YAMLSeq<Node>;
    // Written `[]` because there was nothing in it: what comes now goes on lines of its own.
    if (seq.items.length === 0) seq.flow = false;
    const before = seq.items.map((item) => ({ item, value: item.toJS(document) as unknown, isUsed: false }));
    // Those that only moved first, so that they take their comments along; then what changed in place.
    const kept = value.map((next: unknown, index) => {
      const same = [before[index], ...before].find((candidate) => candidate && !candidate.isUsed && isDeepStrictEqual(candidate.value, next));
      if (same) same.isUsed = true;
      return same?.item;
    });
    seq.items = value.map((next: unknown, index) => {
      if (kept[index]) return kept[index];
      const former = before[index];
      if (!former || former.isUsed) return document.createNode(next) as Node;
      former.isUsed = true;
      return merge(document, former.item, next, library);
    });
    return node;
  }
  if (isScalar(node) && node.value === value) return node;
  const created = document.createNode(value) as Node;
  const { comment, commentBefore, spaceBefore } = node;
  Object.assign(created, comment && { comment }, commentBefore && { commentBefore }, spaceBefore && { spaceBefore });
  return created;
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function scriptNode(document: Document, { isMap, isScalar }: Library) {
  const node: unknown = isMap(document.contents) ? document.contents.get('script', true) : undefined;
  return isScalar(node) ? node : undefined;
}

/** Where a JSON pointer leads: the key itself when there is one, or as close as the text goes. */
function offsetOf(document: Document, path: string, { isMap, isNode, isScalar, isSeq }: Library): number | undefined {
  let node: unknown = document.contents;
  let offset = isNode(node) ? node.range?.[0] : 0;
  for (const part of path.split('/').slice(1)) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
    if (isMap(node)) {
      const pair = node.items.find((item) => isScalar(item.key) && String(item.key.value) === key);
      if (!pair) break;
      offset = (pair.key as Node).range?.[0] ?? offset;
      node = pair.value;
    } else if (isSeq(node)) {
      node = node.items[Number(key)];
      if (!isNode(node)) break;
      offset = node.range?.[0] ?? offset;
    } else break;
  }
  return offset;
}
