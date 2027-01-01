import type { Sound, SoundHandle } from '@nexumplus/sdk';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { pipeline, Transform, type Readable } from 'node:stream';
import type { Engine, Settings } from './engines.ts';
import type { System } from './system.ts';
import { WavReader } from './wav.ts';

const MAX_KEPT_ERROR = 500;

export interface SpeakerEvents {
  /** Where it is heard is not for the voice to know. */
  play: (sound: Sound) => SoundHandle;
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
    const utterance = new Utterance(this.#system, this.#engine, this.#events.play, text, settings);
    this.#current = utterance;
    void utterance.ended.then((error) => {
      if (this.#current !== utterance) return;
      this.#current = undefined;
      this.#events.onEnd(error);
    });
    await utterance.started;
    if (this.#current === utterance) this.#events.onStart();
  }

  /** Resolves once the engine is gone and nothing plays any more. */
  async silence(): Promise<void> {
    await this.#interrupt();
  }

  async #interrupt(): Promise<number> {
    const turn = (this.#turn += 1);
    await this.#current?.stop();
    return turn;
  }
}

/** One text, from the start of the engine to the end of the sound. */
class Utterance {
  /** Rejects when the engine cannot be started, or says nothing that can be played. */
  readonly started: Promise<void>;
  /** Never rejects. */
  readonly ended: Promise<Error | undefined>;
  readonly #engine: ChildProcessWithoutNullStreams;
  readonly #exit: Promise<Error | undefined>;
  #sound: SoundHandle | undefined;
  #isStopped = false;
  #isKilled = false;

  constructor({ launch, maxSpeakingMs }: System, engine: Engine, play: SpeakerEvents['play'], text: string, settings: Settings) {
    const child = launch(engine.program, engine.args(settings));
    this.#engine = child;
    this.#exit = this.#follow(child);
    // Its errors only follow from the end of the program, which is what counts.
    child.stdin.on('error', () => {});

    this.started = this.#start(engine, play, settings).catch((error: unknown) => {
      if (!this.#isStopped) throw error;
    });
    child.stdin.end(`${text}\n`);

    let timeout: Error | undefined;
    const timer = setTimeout(() => {
      timeout = new Error('Speaking took too long');
      this.#kill();
      void this.#sound?.stop();
    }, maxSpeakingMs);
    this.ended = this.#finish()
      .finally(() => clearTimeout(timer))
      .then((error) => (this.#isStopped ? undefined : (timeout ?? error)));
  }

  async stop(): Promise<void> {
    this.#isStopped = true;
    this.#kill();
    await this.#sound?.stop();
    await this.ended;
  }

  async #start({ format }: Engine, play: SpeakerEvents['play'], { volume }: Settings): Promise<void> {
    const { stdout } = this.#engine;
    const wav = format ? undefined : new WavReader();
    // A pipe that breaks only follows from the end of the program, or of the sound.
    const samples: Readable = wav ? pipeline(stdout, wav, () => {}) : volume === 100 ? stdout : pipeline(stdout, scaleSamples(volume / 100), () => {});
    await once(this.#engine, 'spawn');
    const said = format ?? (await wav!.format);
    if (!this.#isStopped) this.#sound = play({ format: said, samples });
  }

  async #finish(): Promise<Error | undefined> {
    let error: Error | undefined;
    try {
      await this.started;
      await this.#sound?.ended;
    } catch (caught) {
      error = caught as Error;
    }
    // It would go on for nobody. When it has nothing left to say, how it ends says more.
    if (!this.#engine.stdout.readableEnded) this.#kill();
    return (await this.#exit) ?? error;
  }

  /** By its own handle. */
  #kill(): void {
    this.#isKilled = true;
    this.#engine.kill('SIGKILL');
  }

  #follow(child: ChildProcessWithoutNullStreams): Promise<Error | undefined> {
    let problem = '';
    child.stderr.on('data', (chunk: Buffer) => {
      problem = (problem + chunk.toString('utf8')).slice(-MAX_KEPT_ERROR);
    });
    return new Promise((resolve) => {
      child.on('error', (error) => {
        // Also emitted when it could not be killed: it is still there then.
        if (child.pid === undefined) resolve(error);
      });
      child.on('exit', (code, signal) => {
        resolve(code === 0 || this.#isKilled ? undefined : new Error(`The engine ended with ${code ?? signal}: ${problem.trim()}`));
      });
    });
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
