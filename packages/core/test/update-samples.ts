import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { createTar, type TarEntry } from '@nexumplus/sdk/pack';
import type { ReleaseInfo } from '../src/update/release-files.ts';
import { STAND_IN_NODE, toReleaseInfo } from './shell.ts';
import type { GitHubFolder } from './store-samples.ts';

export const SERVER = 'nexum-samples/server';

export interface ServerRelease {
  version: string;
  /** What `release.json` says in the archive, beside what it should. */
  info?: Partial<ReleaseInfo> & Record<string, unknown>;
  /** What is attached to the release says otherwise. */
  summary?: Record<string, unknown>;
  main?: string;
  /** What stands for Node. */
  node?: string;
  entries?: TarEntry[];
  /** Instead of the archive. */
  archive?: Buffer;
  sums?: string | null;
  release?: object;
}

/** Publishes a version of the server, as `scripts/release.mjs` would, with next to nothing in it. */
export function publishServer(github: GitHubFolder, { version, info = {}, summary = {}, main = 'exit 0\n', node = STAND_IN_NODE, entries = [], archive, sums, release = {} }: ServerRelease): string {
  const about = toReleaseInfo(version, info);
  const content = archive ?? gzipSync(
    createTar([
      { path: 'release.json', content: Buffer.from(JSON.stringify(about)) },
      { path: 'bin/node', content: Buffer.from(node), isExecutable: true },
      { path: 'packages/core/dist/main.js', content: Buffer.from(main) },
      { path: 'node_modules/@scope/some+name/index.js', content: Buffer.from('export {};') },
      ...entries,
    ]),
  );
  const fileName = `nexum-plus-${version}-linux-arm64.tar.gz`;
  const sha256 = createHash('sha256').update(content).digest('hex');
  const described = { ...about, arch: undefined, archives: { arm64: { fileName, size: content.length, unpackedSize: 4_000, sha256 } }, ...summary };
  const list = sums === undefined ? `${sha256}  ${fileName}\n` : sums;
  github.publish(
    SERVER,
    `v${version}`,
    {
      [fileName]: content,
      [`nexum-plus-${version}.json`]: Buffer.from(JSON.stringify(described)),
      ...(list !== null && { SHA256SUMS: Buffer.from(list) }),
    },
    release,
  );
  return sha256;
}
