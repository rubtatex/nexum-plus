import { pipeline } from 'node:stream';
import type { FastifyBaseLogger } from 'fastify';
import type { AudioFormat } from '@nexumplus/sdk';
import { deferEnd, OutputFailure, type Playback } from './playback.ts';
import type { SharedSamples } from './shared-samples.ts';
import type { AudioSystem } from './system.ts';

const PLAYER = 'aplay';
const LIST_TIMEOUT_MS = 10_000;
const MAX_LISTED_BYTES = 256 * 1024;
const MAX_OUTPUTS = 255;
const MAX_KEPT_ERROR = 500;
export const DEFAULT_DEVICE = 'default';
/** No dot: it is part of the keys of a live topic. */
const DEVICE_NAME = /^[a-z][\w:=,-]{0,127}$/i;

/** An output of ALSA. */
export interface ServerOutput {
  device: string;
  /** As the machine says it. */
  name: string;
}

/** The sound outputs of the machine, played on with `aplay`. None without this program. */
export class ServerOutputs {
  readonly #system: AudioSystem | undefined;
  readonly #log: FastifyBaseLogger;
  #outputs: ServerOutput[] = [];
  #listing: Promise<void> | undefined;

  constructor(system: AudioSystem | undefined, log: FastifyBaseLogger) {
    this.#system = system;
    this.#log = log;
  }

  /** The first one is the default output. */
  list(): readonly ServerOutput[] {
    return this.#outputs;
  }

  has(device: string): boolean {
    return this.#outputs.some((output) => output.device === device);
  }

  /** Looks again at what the machine has: a card may have been plugged in. */
  refresh(): Promise<void> {
    this.#listing ??= this.#read().finally(() => (this.#listing = undefined));
    return this.#listing;
  }

  /** Resolves once a look at the machine that is under way is over. */
  async settled(): Promise<void> {
    await this.#listing;
  }

  async #read(): Promise<void> {
    if (!this.#system) return;
    try {
      const player = await this.#system.find(PLAYER);
      this.#outputs = player ? parseOutputs(await this.#ask(this.#system, player)) : [];
    } catch (error) {
      this.#log.warn({ err: error }, 'the sound outputs could not be listed');
      this.#outputs = [];
    }
  }

  async #ask({ launch }: AudioSystem, player: string): Promise<string> {
    const child = launch(player, ['-L']);
    const kept: Buffer[] = [];
    let size = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      if (size < MAX_LISTED_BYTES) kept.push(chunk);
      size += chunk.length;
    });
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.stdin.end();
    const timer = setTimeout(() => child.kill('SIGKILL'), LIST_TIMEOUT_MS);
    const code = await new Promise<number | null>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    }).finally(() => clearTimeout(timer));
    if (code !== 0) throw new Error(`${PLAYER} ended with ${code}`);
    return Buffer.concat(kept).toString('utf8');
  }

  async play(device: string, { sampleRate, channels }: AudioFormat, samples: SharedSamples): Promise<Playback> {
    const player = this.#system && (await this.#system.find(PLAYER));
    if (!this.#system || !player) throw new OutputFailure('unavailable', `${PLAYER} was not found on the server`);
    const { launch } = this.#system;
    const child = launch(player, ['-q', '-D', device, '-t', 'raw', '-f', 'S16_LE', '-c', String(channels), '-r', String(sampleRate), '-']);
    const { ended, end, fail } = deferEnd();
    let isStopped = false;
    let problem = '';
    child.stdout.resume();
    child.stderr.on('data', (chunk: Buffer) => {
      problem = (problem + chunk.toString('utf8')).slice(-MAX_KEPT_ERROR);
    });
    const reader = samples.open();
    // It may end without reading everything: its own end is what counts, unless there was nothing left to give it.
    pipeline(reader, child.stdin, () => {});
    child.on('error', (error) => {
      // Also emitted when it could not be killed: it is still there then.
      if (child.pid === undefined) fail(new OutputFailure('failed', error.message));
    });
    child.on('exit', (code, signal) => {
      reader.destroy();
      if (isStopped) end();
      else if (reader.errored) fail(new OutputFailure('failed', reader.errored.message));
      else if (code !== 0) fail(new OutputFailure('failed', `${PLAYER} ended with ${code ?? signal}: ${problem.trim()}`));
      else end();
    });
    return {
      ended,
      stop: async () => {
        isStopped = true;
        // By its own handle.
        child.kill('SIGKILL');
        await ended.catch(() => {});
      },
    };
  }
}

/**
 * `aplay -L`: each name, then what it is on indented lines. Only those that convert the sound suit any of them. The default one
 * is there as soon as the machine has any, whether or not it is listed.
 */
export function parseOutputs(text: string): ServerOutput[] {
  const lines = text.split(/\r?\n/);
  const cards = lines.flatMap((device, index): ServerOutput[] => {
    if (!device.startsWith('plughw:') || !DEVICE_NAME.test(device)) return [];
    const next = lines[index + 1] ?? '';
    const name = /^\s+\S/.test(next) ? next.trim() : device;
    return [{ device, name: name.slice(0, 128) }];
  });
  const hasDefault = cards.length > 0 || lines.includes(DEFAULT_DEVICE);
  return [...(hasDefault ? [{ device: DEFAULT_DEVICE, name: 'Default output' }] : []), ...cards.slice(0, MAX_OUTPUTS)];
}
