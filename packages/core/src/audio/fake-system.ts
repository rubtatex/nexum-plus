import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { AudioSystem } from './system.ts';

/** Stands for a program that runs, driven by the test. */
export class FakeProcess extends EventEmitter {
  readonly args: readonly string[];
  readonly pid = 1;
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  /** What it was given so far. */
  readonly #received: Buffer[] = [];
  readonly isFed: Promise<void>;
  isRunning = true;

  constructor(args: readonly string[]) {
    super();
    this.args = args;
    this.stdin.on('data', (chunk: Buffer) => this.#received.push(chunk));
    this.isFed = new Promise((resolve) => this.stdin.once('end', resolve));
    process.nextTick(() => this.emit('spawn'));
  }

  get received(): Buffer {
    return Buffer.concat(this.#received);
  }

  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.stdout.end();
    this.stderr.end();
    process.nextTick(() => {
      this.emit('exit', code, signal);
      this.emit('close', code, signal);
    });
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.exit(null, signal);
    return true;
  }

  asChild(): ChildProcessWithoutNullStreams {
    return this as unknown as ChildProcessWithoutNullStreams;
  }
}

/** A machine with `aplay` and the outputs the test gives. What is played ends with its samples, unless `isEndless`. */
export class FakeAudioSystem implements AudioSystem {
  /** ALSA names, with what they are. */
  outputs: Record<string, string> = { 'plughw:CARD=vc4hdmi,DEV=0': 'vc4-hdmi, MAI PCM' };
  hasPlayer = true;
  isEndless = false;
  /** What `aplay` says of an output it cannot open, by ALSA name. */
  readonly broken = new Map<string, string>();
  /** Each time something was played, whether or not it is over. */
  readonly played: FakeProcess[] = [];

  readonly find = async (name: string): Promise<string | undefined> => (this.hasPlayer && name === 'aplay' ? '/usr/bin/aplay' : undefined);

  readonly launch = (_program: string, args: readonly string[]): ChildProcessWithoutNullStreams => {
    const child = new FakeProcess(args);
    if (args[0] === '-L') {
      const listed = Object.entries(this.outputs).map(([device, name]) => `${device}\n    ${name}\n    More words\n`);
      child.stdout.write(`null\n    Discard all samples\n${listed.join('')}`);
      child.exit(0);
      return child.asChild();
    }
    this.played.push(child);
    const problem = this.broken.get(args[args.indexOf('-D') + 1] ?? '');
    if (problem !== undefined) {
      child.stderr.write(problem);
      setImmediate(() => child.exit(1));
    } else void child.isFed.then(() => this.isEndless || child.exit(0));
    return child.asChild();
  };
}
