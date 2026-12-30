import { isVersion } from '@nexumplus/sdk/pack';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { ApiError } from '../api/errors.ts';
import type { UnpackRules } from '../store/unpack.ts';

/** What a release of the server is made of. `scripts/release.mjs` makes it with the same rules. */
export const ARCHITECTURES = ['arm64', 'x64'] as const;
export type Architecture = (typeof ARCHITECTURES)[number];

/** Of the folders, the start script and the service. Raised when only the installer can bring what a version needs. */
export const LAYOUT = 1;
/** Of the two JSON files below. */
const FORMAT = 1;

export const SUMS_NAME = 'SHA256SUMS';
export const toServerArchiveName = (version: string, arch: Architecture) => `nexum-plus-${version}-linux-${arch}.tar.gz`;
export const toSummaryName = (version: string) => `nexum-plus-${version}.json`;

const MIB = 1024 * 1024;
export const SERVER_ARCHIVE_LIMITS = {
  archiveBytes: 200 * MIB,
  unpackedBytes: 600 * MIB,
  fileBytes: 300 * MIB,
  entries: 10_000,
  /** 155 and 100 characters are what the two fields of a tar hold. */
  pathLength: 240,
} as const;

/** Names of npm have `@` and `+` besides what an integration may use. No segment begins with a dot, so none is `..`. */
const SEGMENT = /^[@A-Za-z0-9_-][A-Za-z0-9@._+-]*$/;
const TOP_FILES = /^(release\.json|README\.md|COPYING|COPYING\.LESSER|NODE-LICENSE|THIRD-PARTY-[A-Z]+\.(md|txt))$/;
const TOP_FOLDERS = /^(bin|packages|integrations|node_modules|packaging)\//;

export const SERVER_RULES: UnpackRules = {
  limits: SERVER_ARCHIVE_LIMITS,
  explainBadPath: (path) => {
    if (path.length > SERVER_ARCHIVE_LIMITS.pathLength) return 'its path is too long';
    const isPlain = path.split('/').every((segment) => SEGMENT.test(segment) && !segment.endsWith('.'));
    return isPlain ? undefined : 'its path is not allowed';
  },
  explainUnexpected: (path, isFile) =>
    (isFile && TOP_FILES.test(path)) || TOP_FOLDERS.test(isFile ? path : `${path}/`) ? undefined : 'a release of the server has no such file',
};

const Version = Type.Refine(Type.String(), isVersion);
const about = {
  format: Type.Literal(FORMAT),
  version: Version,
  /** The oldest version that can be updated to this one directly. */
  minimumVersion: Version,
  layout: Type.Integer({ minimum: 1 }),
  /** Version of Node inside. */
  node: Type.String({ pattern: '^[0-9]+\\.[0-9]+\\.[0-9]+$' }),
  /** What it writes, and the latest it can read. */
  data: Type.Object({ database: Type.Integer({ minimum: 1 }), history: Type.Integer({ minimum: 1 }) }),
};

/** `release.json`, at the root of an archive. */
const ReleaseInfoSchema = Type.Object({ ...about, arch: Type.Enum([...ARCHITECTURES]) });
export type ReleaseInfo = Static<typeof ReleaseInfoSchema>;

const ArchiveSchema = Type.Object({
  fileName: Type.String(),
  size: Type.Integer({ minimum: 1 }),
  unpackedSize: Type.Integer({ minimum: 1 }),
  sha256: Type.String({ pattern: '^[0-9a-f]{64}$' }),
});
/** Attached to a release beside the archives, to know what they are without downloading one. */
const ReleaseSummarySchema = Type.Object({
  ...about,
  archives: Type.Partial(Type.Object({ arm64: ArchiveSchema, x64: ArchiveSchema })),
});
export type ReleaseSummary = Static<typeof ReleaseSummarySchema>;

export const SUMMARY_MAX_BYTES = 64 * 1024;

export const parseReleaseInfo = (text: string): ReleaseInfo => parse(ReleaseInfoSchema, text, 'release.json');
/** Without what it may say besides. */
export const parseReleaseSummary = (text: string): ReleaseSummary => parse(ReleaseSummarySchema, text, 'The description of the release');

function parse<Schema extends typeof ReleaseInfoSchema | typeof ReleaseSummarySchema>(schema: Schema, text: string, what: string): Static<Schema> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ApiError(422, 'bad_release', `${what} is not JSON`);
  }
  // A later server may describe itself in ways this one cannot understand: the installer of that version can.
  if (typeof value === 'object' && value !== null && Number((value as { format?: unknown }).format) > FORMAT) {
    throw new ApiError(409, 'installer_needed', 'This release is made for a later installation: run the installer');
  }
  if (!Value.Check(schema, value)) throw new ApiError(422, 'bad_release', `${what} is not what it should be`);
  return Value.Clean(schema, value) as Static<Schema>;
}

/** The SHA-256 of a file in the format of `sha256sum`. */
export function findSum(sums: string, fileName: string): string | undefined {
  for (const line of sums.split('\n')) {
    const [, sum, name] = /^([0-9a-f]{64}) [ *](\S+)\r?$/.exec(line) ?? [];
    if (name === fileName) return sum;
  }
  return undefined;
}
