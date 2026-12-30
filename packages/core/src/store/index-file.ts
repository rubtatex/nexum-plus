import { isUsableId, isVersion } from '@nexumplus/sdk/pack';
import { parseCoordinates } from './repository.ts';
import { isPlainText } from './texts.ts';

/** The format this server reads. `docs/store-index.md` describes it. */
export const INDEX_SCHEMA_VERSION = 1;
const MAX_ENTRIES = 1_000;

export interface IndexEntry {
  id: string;
  /** `owner/name` */
  repository: string;
  name: string;
  description: string | null;
  /** SHA-256 of the archive of some versions, in hexadecimal. */
  digests: ReadonlyMap<string, string>;
}

export type ParsedIndex =
  | { state: 'ok'; entries: IndexEntry[]; ignored: number }
  /** Not an index, or one written for a later server. */
  | { state: 'invalid' | 'unsupported' };

/** A bad entry only loses itself. What is unknown is ignored. */
export function parseIndex(text: string): ParsedIndex {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return { state: 'invalid' };
  }
  if (!isObject(file) || !Number.isInteger(file.schemaVersion)) return { state: 'invalid' };
  if (Number(file.schemaVersion) > INDEX_SCHEMA_VERSION) return { state: 'unsupported' };
  if (file.schemaVersion !== INDEX_SCHEMA_VERSION || !Array.isArray(file.integrations)) return { state: 'invalid' };

  const listed = file.integrations as unknown[];
  const entries = new Map<string, IndexEntry>();
  for (const item of listed.slice(0, MAX_ENTRIES)) {
    const entry = parseEntry(item);
    // The first one is right: an id is one integration.
    if (entry && !entries.has(entry.id)) entries.set(entry.id, entry);
  }
  return { state: 'ok', entries: [...entries.values()], ignored: listed.length - entries.size };
}

function parseEntry(item: unknown): IndexEntry | undefined {
  if (!isObject(item)) return undefined;
  const { id, repository, name, description = null, digests = {} } = item;
  if (typeof id !== 'string' || !isUsableId(id)) return undefined;
  if (typeof repository !== 'string' || !parseCoordinates(repository)) return undefined;
  if (!isPlainText(name) || (description !== null && !isPlainText(description)) || !isObject(digests)) return undefined;
  const pinned = new Map<string, string>();
  for (const [version, digest] of Object.entries(digests)) {
    const [, hex] = typeof digest === 'string' ? (/^sha256:([0-9a-f]{64})$/.exec(digest) ?? []) : [];
    // Installing without the check it asks for would be worse than not listing it.
    if (!isVersion(version) || !hex) return undefined;
    pinned.set(version, hex);
  }
  return { id, repository, name, description, digests: pinned };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
