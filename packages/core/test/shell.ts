import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onTestFinished } from 'vitest';

/** The scripts are for Linux. On Windows, those who develop have the shell of Git; never the one of WSL, another machine. */
const GIT_BASH = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe');
export const BASH = process.platform === 'win32' ? GIT_BASH : '/bin/bash';
export const HAS_BASH = existsSync(BASH);

export const REPOSITORY_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

/** Forward slashes, which every shell and Node understand. */
export const toShellPath = (path: string) => path.replaceAll('\\', '/');

export interface ShellResult {
  /** Null when it was killed. */
  code: number | null;
  output: string;
}

export function runBash(args: string[], env: Record<string, string> = {}, input = ''): Promise<ShellResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(BASH, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    const read = (chunk: Buffer) => (output += chunk.toString('utf8'));
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
    child.on('error', reject);
    // Not `close`: what was left in the background keeps the pipes.
    child.on('exit', (code) => setTimeout(() => resolve({ code, output }), 20));
  });
}

export function makeFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'nexum-test-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }));
  return folder;
}

export function write(path: string, content: string, isExecutable = false): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
  if (isExecutable) chmodSync(path, 0o755);
}

/** Runs what it is given as a shell script: `main.js` of a stand-in version is one. */
export const STAND_IN_NODE = `#!/bin/sh
if [ "$1" = --version ]; then echo v26.15.1; exit 0; fi
exec sh "$@"
`;

export const toReleaseInfo = (version: string, changes: object = {}) => ({
  format: 1,
  version,
  minimumVersion: '0.1.0',
  layout: 1,
  node: '26.15.1',
  data: { database: 11, history: 1 },
  arch: 'arm64',
  ...changes,
});

/** A version with nothing in it but what the start script and the server look at. */
export function writeVersion(versionsPath: string, version: string, main = 'exit 0\n', info: object = {}): void {
  const root = join(versionsPath, version);
  write(join(root, 'bin/node'), STAND_IN_NODE, true);
  write(join(root, 'packages/core/dist/main.js'), main);
  write(join(root, 'release.json'), JSON.stringify(toReleaseInfo(version, info)));
}
