import type { JsonObject } from '@nexumplus/sdk';
import { basename } from 'node:path';

export interface PiperVoice {
  engine: 'piper';
  /** Path of the program. */
  program: string;
  /** Path of the `.onnx` file. */
  model: string;
}

export interface EspeakVoice {
  engine: 'espeak';
  /** A language it knows: `fr-fr`. */
  language: string;
}

export interface VoiceEntry {
  name: string;
  voice: PiperVoice | EspeakVoice;
  /** An output of ALSA. */
  output: string;
  /** Percent. */
  volume: number;
  /** Percent of the normal speed. */
  rate: number;
}

export const VOLUME = { min: 0, max: 100, step: 5, default: 100 };
export const RATE = { min: 50, max: 200, step: 5, default: 100 };

/**
 * The path is typed by whoever configures the server. Holding it to this name keeps the form from being a
 * way to start any program of the machine.
 */
export const isPiperName = (path: string) => /^piper(?:-tts)?$/.test(basename(path));
export const isModelName = (path: string) => /^[^-].*\.onnx$/i.test(basename(path));
export const isLanguage = (text: string) => /^[a-z][a-z0-9-]{0,31}$/i.test(text);
export const isOutput = (text: string) => /^[a-z][\w:=,.-]{0,127}$/i.test(text);

export function parseEntry({ name, engine, program, model, language, output, volume, rate }: JsonObject): VoiceEntry {
  if (typeof name !== 'string' || typeof output !== 'string' || !isOutput(output)) throw new Error('Not the data of a voice');
  return {
    name,
    voice: parseVoice({ engine, program, model, language }),
    output,
    volume: within(volume, VOLUME),
    rate: within(rate, RATE),
  };
}

function parseVoice({ engine, program, model, language }: Record<string, unknown>): VoiceEntry['voice'] {
  if (engine === 'espeak' && typeof language === 'string' && isLanguage(language)) return { engine, language };
  if (
    engine === 'piper' &&
    typeof program === 'string' &&
    typeof model === 'string' &&
    isPiperName(program) &&
    isModelName(model)
  ) {
    return { engine, program, model };
  }
  throw new Error('Not the data of a voice');
}

export function serializeEntry({ voice, ...rest }: VoiceEntry): JsonObject {
  return { ...rest, ...voice };
}

function within(value: unknown, { min, max, default: usual }: typeof VOLUME): number {
  return typeof value === 'number' && value >= min && value <= max ? value : usual;
}
