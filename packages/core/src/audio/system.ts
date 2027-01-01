import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** How the machine makes sound. Tests give another one. */
export interface AudioSystem {
  /** The path of a program the system installed. */
  find: (name: string) => Promise<string | undefined>;
  /** Never through a shell: arguments reach the program as they are. */
  launch: (program: string, args: readonly string[]) => ChildProcessWithoutNullStreams;
}

/** `PATH` is not used: whoever starts the server could change it. */
const DIRECTORIES = process.platform === 'linux' ? ['/usr/bin', '/usr/local/bin'] : [];

export const SYSTEM_AUDIO: AudioSystem = {
  find: (name) => findIn(DIRECTORIES, name),
  launch: (program, args) => spawn(program, args, { shell: false, stdio: 'pipe', windowsHide: true, env: { ...process.env, LC_ALL: 'C.UTF-8' } }),
};

export async function findIn(directories: readonly string[], name: string): Promise<string | undefined> {
  for (const directory of directories) {
    const path = join(directory, name);
    try {
      await access(path, constants.X_OK);
      if ((await stat(path)).isFile()) return path;
    } catch {
      // Not in this one.
    }
  }
  return undefined;
}
