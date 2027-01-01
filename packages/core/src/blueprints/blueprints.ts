import { createHash } from 'node:crypto';
import type { Auth } from '../access/accounts.ts';
import { ApiError, type Problem } from '../api/errors.ts';
import { AUTOMATION_LIMITS, BLUEPRINT_LIMITS as LIMITS } from '../api/limits.ts';
import type { Blueprint, BlueprintChanges, BlueprintDetails, BlueprintPreview } from '../api/types.ts';
import { ownerOf, revisionOf, type Automations } from '../automations/automations.ts';
import { readBlueprint, type ReadBlueprint } from '../automations/text.ts';
import type { BlueprintHead } from '../automations/validate.ts';
import { firstFreeId, toReadableId } from '../devices/ids.ts';
import type { BlueprintRecord, Storage } from '../storage/storage.ts';
import type { GitHub } from '../store/github.ts';
import { parsePlace } from './address.ts';
import type { BlueprintLibrary, StoredBlueprint } from './library.ts';

export interface BlueprintsOptions {
  storage: Storage;
  library: BlueprintLibrary;
  automations: Automations;
  /** Undefined: this server reads nothing from the outside. */
  github: GitHub | undefined;
}

/** A text to keep, once everything about it is right. */
interface Sound {
  text: string;
  head: BlueprintHead;
  source: string | null;
}

/**
 * Rules someone wrote for others to use. Nothing here gives a blueprint any right: what it says is checked and run as if the person who
 * uses it had written it. Whoever asks holds `automations.manage`. Nothing is fetched, nor changes, unless someone asks.
 */
export class Blueprints {
  readonly #options: BlueprintsOptions;

  constructor(options: BlueprintsOptions) {
    this.#options = options;
  }

  list(): Blueprint[] {
    return this.#options.library.list().map((stored) => this.#show(stored));
  }

  get(id: string): BlueprintDetails {
    const stored = this.#require(id);
    return { ...this.#show(stored), text: stored.record.text, problems: stored.problems };
  }

  /** Reads one and says what is wrong with it. Keeps nothing. */
  async preview(sent: { text?: string | undefined; address?: string | undefined }): Promise<BlueprintPreview> {
    if ((sent.text === undefined) === (sent.address === undefined)) throw new ApiError(400, 'invalid_request', 'Send either a text or an address');
    const { text, source } = sent.text === undefined ? await this.#fetch(sent.address!) : { text: sent.text, source: null };
    const read = readBlueprint(text);
    return { text, source, hash: hashOf(text), valid: read.body !== undefined, problems: read.problems, blueprint: read.head ?? null };
  }

  create(auth: Auth, text: string): BlueprintDetails {
    return this.#add(auth, sound(text, null));
  }

  /** `hash`: of the text that was shown. Another one is not what the person agreed to. */
  async import(auth: Auth, address: string, hash: string): Promise<BlueprintDetails> {
    const { text, source } = await this.#fetch(address);
    requireHash(text, hash);
    return this.#add(auth, sound(text, source));
  }

  /** What another text would change: the one given, or without one what is now where it came from. */
  async compare(auth: Auth, id: string, sent?: string): Promise<BlueprintChanges> {
    const text = sent ?? (await this.#fetchAgain(id)).text;
    // Read after the wait: it may have changed meanwhile.
    const stored = this.#require(id);
    const { library, automations } = this.#options;
    const next = readBlueprint(text);
    const tried = automations.tryBlueprint(auth, id, (wanted) => (wanted === id ? next : library.find(wanted)));
    const [before, after] = [stored, next].map(({ head }) => new Map((head?.inputs ?? []).map((input) => [input.key, input])));
    const changed = [...after!].filter(([key, input]) => before!.has(key) && !isSameInput(input, before!.get(key)!));
    return {
      revision: revisionOf(stored.record),
      hash: hashOf(text),
      text,
      same: text === stored.record.text,
      valid: next.body !== undefined && next.head?.kind === stored.record.kind,
      problems: [...next.problems, ...(next.head && next.head.kind !== stored.record.kind ? [otherKind()] : [])],
      blueprint: next.head ?? null,
      inputs: {
        added: [...after!.keys()].filter((key) => !before!.has(key)),
        removed: [...before!.keys()].filter((key) => !after!.has(key)),
        changed: changed.map(([key]) => key),
      },
      automations: automations.usersOf(id).map(({ id: automation, name, running, ownerId, tokenName }) => {
        const problems = tried.get(automation) ?? [];
        const isOwn = ownerId === auth.user.id && tokenName === ownerOf(auth).tokenName;
        return { id: automation, name, running, changesOwner: !isOwn, valid: !problems.some(({ severity }) => severity === 'error'), problems };
      }),
    };
  }

  /** Written here: it no longer comes from where it was imported. */
  setText(auth: Auth, id: string, revision: string, text: string): BlueprintDetails {
    return this.#replace(auth, id, revision, sound(text, null));
  }

  async takeNewVersion(auth: Auth, id: string, revision: string, hash: string): Promise<BlueprintDetails> {
    this.#requireRevision(id, revision);
    const { text, source } = await this.#fetchAgain(id);
    requireHash(text, hash);
    return this.#replace(auth, id, revision, sound(text, source));
  }

  /** `detach`: the automations that use it first keep what it says as their own. */
  delete(auth: Auth, id: string, detach: boolean): void {
    this.#require(id);
    const { automations, storage, library } = this.#options;
    if (detach) automations.detachFrom(auth, id);
    const users = automations.usersOf(id);
    if (users.length > 0) {
      throw new ApiError(409, 'blueprint_in_use', 'Automations use this blueprint', {
        blockers: users.map(({ id: automation, name }) => ({ kind: 'automation', id: automation, name, reasons: [] })),
      });
    }
    storage.transaction(() => storage.blueprints.delete(id));
    library.remove(id);
  }

  // ---

  #add(auth: Auth, { text, head, source }: Sound): BlueprintDetails {
    const { library, storage, automations } = this.#options;
    if (library.list().length >= LIMITS.blueprints) throw new ApiError(409, 'too_many_blueprints', `There can be at most ${LIMITS.blueprints} blueprints`);
    const id = firstFreeId(toReadableId(head.name, 'blueprint'), (candidate) => library.find(candidate) === undefined);
    const now = Date.now();
    const record: BlueprintRecord = { id, kind: head.kind, name: head.name, text, source, hash: hashOf(text), savedBy: ownerOf(auth), savedAt: now, createdAt: now };
    // Nothing can use it yet. If something did, it must not run this with the rights of someone who never saw it.
    automations.changeBlueprint(auth, id, () => storage.blueprints.insert(record), () => library.put(record));
    return this.get(id);
  }

  #replace(auth: Auth, id: string, revision: string, { text, head, source }: Sound): BlueprintDetails {
    const { record } = this.#requireRevision(id, revision);
    if (head.kind !== record.kind) throw new ApiError(400, 'invalid_blueprint', otherKind().message, { problems: [otherKind()] });
    const { library, storage, automations } = this.#options;
    const next = { ...record, name: head.name, text, source, hash: hashOf(text), savedBy: ownerOf(auth), savedAt: Math.max(Date.now(), record.savedAt + 1) };
    automations.changeBlueprint(auth, id, () => storage.blueprints.update(next), () => library.put(next));
    return this.get(id);
  }

  #show({ record, head, body }: StoredBlueprint): Blueprint {
    const { id, kind, name, source, hash, savedBy, savedAt } = record;
    return {
      id,
      kind,
      name,
      description: head?.description ?? null,
      author: head?.author ?? null,
      inputs: head?.inputs ?? [],
      source,
      hash,
      revision: revisionOf(record),
      valid: body !== undefined,
      savedBy: { name: savedBy.userName, token: savedBy.tokenName },
      savedAt: new Date(savedAt).toISOString(),
      automations: this.#options.automations.usersOf(id).map(({ id: automation, name: called }) => ({ id: automation, name: called })),
    };
  }

  async #fetchAgain(id: string): Promise<{ text: string; source: string }> {
    const { source } = this.#require(id).record;
    if (source === null) throw new ApiError(409, 'no_source', 'This blueprint does not come from an address');
    return this.#fetch(source);
  }

  async #fetch(address: string): Promise<{ text: string; source: string }> {
    const { place, source } = parsePlace(address);
    const { github } = this.#options;
    if (!github) throw new ApiError(502, 'github_unreachable', 'This server does not reach GitHub');
    const { textBytes } = AUTOMATION_LIMITS;
    const bytes = await github.readBlueprint(place, textBytes).catch((error: unknown) => {
      if (error instanceof ApiError && error.code === 'too_large') throw new ApiError(422, 'text_too_long', `The text takes at most ${textBytes / 1024} KB`);
      throw error;
    });
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw notText();
    }
    if (text.includes('\0')) throw notText();
    return { text, source };
  }

  #require(id: string): StoredBlueprint {
    const stored = this.#options.library.find(id);
    if (!stored) throw new ApiError(404, 'unknown_blueprint', 'No such blueprint');
    return stored;
  }

  #requireRevision(id: string, revision: string): StoredBlueprint {
    const stored = this.#require(id);
    if (revisionOf(stored.record) !== revision) throw new ApiError(409, 'content_changed', 'This blueprint changed meanwhile: read it again');
    return stored;
  }
}

function sound(text: string, source: string | null): Sound {
  const { head, body, problems }: ReadBlueprint = readBlueprint(text);
  if (head && body) return { text, head, source };
  const first = problems.find(({ severity }) => severity === 'error');
  const message = first ? `${first.message}${first.line === null ? '' : ` (line ${first.line})`}` : 'This is not a blueprint';
  throw new ApiError(400, 'invalid_blueprint', message, { problems });
}

const isSameInput = (one: object, other: object) => JSON.stringify(one) === JSON.stringify(other);

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex');

function requireHash(text: string, hash: string): void {
  if (hashOf(text) !== hash) throw new ApiError(409, 'content_changed', 'What is at this address is no longer what was shown: read it again');
}

const otherKind = (): Problem => ({
  severity: 'error',
  code: 'blueprint_kind_changed',
  message: 'A blueprint keeps its kind: import this one as another',
  path: '/blueprint/kind',
  line: null,
  column: null,
});

const notText = () => new ApiError(422, 'not_a_text', 'This file is not a text');
