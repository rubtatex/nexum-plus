import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { pipeline, Transform } from 'node:stream';
import type { Engine, Settings } from './engines.ts';
import type { System } from './system.ts';

const MAX_KEPT_ERROR = 500;

export interface SpeakerEvents {
  onStart: () => void;
  /** With an error when it did not go to its end by itself, or when it took too long. */
  onEnd: (error?: Error) => void;
}

/** Says one text at a time. Nothing runs in between. */
export class Speaker {
  readonly #system: System;
  readonly #engine: Engine;
  readonly #events: SpeakerEvents;
  #current: Utterance | undefined;
  /** Incremented by whatever makes an earlier text pointless. */
  #turn = 0;

  constructor(system: System, engine: Engine, events: SpeakerEvents) {
    this.#system = system;
    this.#engine = engine;
    this.#events = events;
  }

  /** Resolves once it is being said, or replaced before that. */
  async speak(text: string, settings: Settings): Promise<void> {
    const turn = await this.#interrupt();
    if (turn !== this.#turn) return;
    const utterance = new Utterance(this.#system, this.#engine, text, settings);
    this.#current = utterance;
    void utterance.ended.then((error) => {
      if (this.#current !== utterance) return;
      this.#current = undefined;
      this.#events.onEnd(error);
    });
    await utterance.started;
    if (this.#current === utterance) this.#events.onStart();
  }

  /** Resolves once both programs are gone. */
  async silence(): Promise<void> {
    await this.#interrupt();
  }

  async #interrupt(): Promise<number> {
    const turn = (this.#turn += 1);
    await this.#current?.stop();
    return turn;
  }
}

/** The two programs of one text, from their start to their end. */
class Utterance {
  /** Rejects when one of them cannot be started. */
  readonly started: Promise<void>;
  /** Never rejects. */
  readonly ended: Promise<Error | undefined>;
  readonly #processes: ChildProcessWithoutNullStreams[] = [];
  readonly #exits: Promise<Error | undefined>[] = [];
  #isStopped = false;

  constructor({ launch, maxSpeakingMs }: System, engine: Engine, text: string, settings: Settings) {
    const player = this.#track(launch(engine.player, engine.playerArgs), 'player');
    let voice: ChildProcessWithoutNullStreams;
    try {
      voice = this.#track(launch(engine.program, engine.args(settings)), 'engine');
    } catch (error) {
      this.#kill();
      throw error;
    }
    this.started = Promise.all([once(player, 'spawn'), once(voice, 'spawn')]).then(() => {});
    // The one that did start would wait for the other.
    this.started.catch(() => this.#kill());

    const [playerExit, voiceExit] = this.#exits as [Promise<Error | undefined>, Promise<Error | undefined>];
    // Without a player, the engine would wait for ever to be listened to.
    void playerExit.then(() => voice.kill('SIGKILL'));
    let wasPlayerFirst = false;
    void playerExit.then(() => (wasPlayerFirst = true));

    const steps = engine.isVolumeApplied || settings.volume === 100 ? [] : [scaleSamples(settings.volume / 100)];
    // Errors of the pipes only follow from the end of a program, which is what counts.
    pipeline([voice.stdout, ...steps, player.stdin], () => {});
    player.stdout.resume();
    voice.stdin.end(`${text}\n`);

    let timeout: Error | undefined;
    const timer = setTimeout(() => {
      timeout = new Error('Speaking took too long');
      this.#kill();
    }, maxSpeakingMs);
    this.ended = (async () => {
      const voiceError = await voiceExit;
      const voiceFailed = wasPlayerFirst ? undefined : voiceError;
      const playerError = await playerExit;
      clearTimeout(timer);
      return this.#isStopped ? undefined : (timeout ?? voiceFailed ?? playerError);
    })();
  }

  async stop(): Promise<void> {
    this.#isStopped = true;
    this.#kill();
    await this.ended;
  }

  /** By their own handles, the player first since it is the one that is heard. */
  #kill(): void {
    for (const child of this.#processes) child.kill('SIGKILL');
  }

  #track(child: ChildProcessWithoutNullStreams, what: string): ChildProcessWithoutNullStreams {
    let problem = '';
    child.stderr.on('data', (chunk: Buffer) => {
      problem = (problem + chunk.toString('utf8')).slice(-MAX_KEPT_ERROR);
    });
    child.stdin.on('error', () => {});
    this.#processes.push(child);
    this.#exits.push(
      new Promise((resolve) => {
        child.on('error', (error) => {
          // Also emitted when it could not be killed: it is still there then.
          if (child.pid === undefined) resolve(error);
        });
        child.on('exit', (code, signal) => {
          resolve(code === 0 ? undefined : new Error(`The ${what} ended with ${code ?? signal}: ${problem.trim()}`));
        });
      }),
    );
    return child;
  }
}

/** Samples of 16 bits, little endian. A chunk may end in the middle of one. */
export function scaleSamples(factor: number): Transform {
  let rest = Buffer.alloc(0);
  return new Transform({
    transform: (chunk: Buffer, _encoding, done) => {
      const input = Buffer.concat([rest, chunk]);
      const length = input.length - (input.length % 2);
      const output = Buffer.allocUnsafe(length);
      for (let at = 0; at < length; at += 2) output.writeInt16LE(Math.round(input.readInt16LE(at) * factor), at);
      rest = input.subarray(length);
      done(null, output);
    },
  });
}
