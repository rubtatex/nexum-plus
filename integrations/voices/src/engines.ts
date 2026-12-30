import { open } from 'node:fs/promises';
import type { VoiceEntry } from './entry.ts';
import { findProgram, isProgram, isRegularFile, type System } from './system.ts';

const PLAYER = 'aplay';
const ESPEAK = 'espeak-ng';
const ESPEAK_WORDS_PER_MINUTE = 175;
const MAX_CONFIG_BYTES = 1024 * 1024;

/** A program that is not on the machine, or a file that is not there. */
export class MissingError extends Error {
  override readonly name = 'MissingError';
  /** Which part of the configuration it is about. */
  readonly part: 'player' | 'program' | 'model' | 'config';

  constructor(part: MissingError['part'], message: string) {
    super(message);
    this.part = part;
  }
}

export interface Settings {
  volume: number;
  rate: number;
}

/** The two programs that speak: the first reads text and writes sound, the second plays it. */
export interface Engine {
  program: string;
  args: (settings: Settings) => string[];
  player: string;
  playerArgs: string[];
  /** Raw samples have no volume of their own: they are scaled on the way. */
  isVolumeApplied: boolean;
}

export async function findPlayer(system: System): Promise<string> {
  return (await findProgram(system, PLAYER)) ?? missing('player', PLAYER);
}

export async function findEspeak(system: System): Promise<string> {
  return (await findProgram(system, ESPEAK)) ?? missing('program', ESPEAK);
}

/** Checks everything the voice needs. Throws a `MissingError` that names what is not there. */
export async function prepareEngine(
  system: System,
  { voice, output }: Pick<VoiceEntry, 'voice' | 'output'>,
): Promise<Engine> {
  const player = await findPlayer(system);
  const playerArgs = ['-q', '-D', output];
  if (voice.engine === 'espeak') {
    return {
      program: await findEspeak(system),
      args: ({ volume, rate }) => [
        ...['-v', voice.language, '-a', String(volume)],
        ...['-s', String(Math.round((ESPEAK_WORDS_PER_MINUTE * rate) / 100))],
        ...['-b', '1', '--stdin', '--stdout'],
      ],
      player,
      playerArgs: [...playerArgs, '-t', 'wav', '-'],
      isVolumeApplied: true,
    };
  }
  const { program, model } = voice;
  if (!(await isProgram(program))) missing('program', program);
  if (!(await isRegularFile(model))) missing('model', model);
  const sampleRate = await readSampleRate(`${model}.json`);
  return {
    program,
    args: ({ rate }) => ['--model', model, '--output-raw', '--length-scale', (100 / rate).toFixed(3)],
    player,
    // Always one channel of 16 bits, however many speakers the model has.
    playerArgs: [...playerArgs, '-t', 'raw', '-f', 'S16_LE', '-c', '1', '-r', String(sampleRate), '-'],
    isVolumeApplied: false,
  };
}

/** The file that comes with each model. Piper does not start without it either. */
async function readSampleRate(path: string): Promise<number> {
  if (!(await isRegularFile(path))) missing('config', path);
  const file = await open(path);
  try {
    const { size } = await file.stat();
    if (size > MAX_CONFIG_BYTES) throw new Error('Too large');
    const { audio } = JSON.parse(await file.readFile('utf8')) as { audio?: { sample_rate?: unknown } };
    const rate = audio?.sample_rate;
    if (typeof rate !== 'number' || !Number.isInteger(rate) || rate < 4_000 || rate > 192_000) throw new Error('No rate');
    return rate;
  } catch (error) {
    throw new MissingError('config', `${path} does not describe a voice (${String(error)})`);
  } finally {
    await file.close();
  }
}

function missing(part: MissingError['part'], what: string): never {
  throw new MissingError(part, `${what} was not found`);
}

/**
 * Text as the engines must take it: on one line, since Piper speaks line by line, and without `[[`, which
 * starts phonemes for both.
 */
export function toSpokenText(text: string): string {
  return text
    .toWellFormed()
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
    .replace(/\[(?=\[)/g, '[ ')
    .trim();
}
