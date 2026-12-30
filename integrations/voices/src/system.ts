import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

/** What the machine offers. Tests give another one. */
export interface System {
  platform: NodeJS.Platform;
  /** Where the system installs its programs. `PATH` is not used: whoever starts the server could change it. */
  directories: readonly string[];
  /** Never through a shell: arguments reach the program as they are. */
  launch: (program: string, args: readonly string[]) => ChildProcessWithoutNullStreams;
  /** Nothing speaks for longer. */
  maxSpeakingMs: number;
}

export const SYSTEM: System = {
  platform: process.platform,
  directories: ['/usr/bin', '/usr/local/bin'],
  launch: (program, args) =>
    spawn(program, args, {
      shell: false,
      stdio: 'pipe',
      windowsHide: true,
      // A service has no language, and Piper would then not read accents.
      env: { ...process.env, LC_ALL: 'C.UTF-8', PYTHONUTF8: '1' },
    }),
  maxSpeakingMs: 120_000,
};

export async function isRegularFile(path: string, mode = constants.R_OK): Promise<boolean> {
  if (!isAbsolute(path)) return false;
  try {
    await access(path, mode);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export const isProgram = (path: string) => isRegularFile(path, constants.X_OK);

export async function findProgram({ directories }: System, name: string): Promise<string | undefined> {
  for (const directory of directories) {
    const path = join(directory, name);
    if (await isProgram(path)) return path;
  }
  return undefined;
}

const MAX_KEPT_BYTES = 256 * 1024;

/** Runs a program to its end. Undefined when it fails or takes too long. */
export async function run(
  { launch }: System,
  program: string,
  args: readonly string[],
  { input = '', timeoutMs, signal }: { input?: string; timeoutMs: number; signal: AbortSignal },
): Promise<{ text: string; size: number } | undefined> {
  if (signal.aborted) return undefined;
  const child = launch(program, args);
  const kept: Buffer[] = [];
  let size = 0;
  child.stdout.on('data', (chunk: Buffer) => {
    if (size < MAX_KEPT_BYTES) kept.push(chunk);
    size += chunk.length;
  });
  child.stderr.resume();
  // It may end without reading everything.
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  const kill = () => child.kill('SIGKILL');
  const timer = setTimeout(kill, timeoutMs);
  signal.addEventListener('abort', kill);
  const code = await new Promise<number | null>((resolve) => {
    child.on('error', () => resolve(null));
    child.on('close', resolve);
  });
  clearTimeout(timer);
  signal.removeEventListener('abort', kill);
  return code === 0 ? { text: Buffer.concat(kept).toString('utf8'), size } : undefined;
}
