import type { ConfigFlow, FlowContext, FlowResult, FormError, FormValues, Option } from '@nexumplus/sdk';
import { findEspeak, findPlayer, MissingError, prepareEngine } from './engines.ts';
import {
  isLanguage,
  isModelName,
  isOutput,
  isPiperName,
  RATE,
  serializeEntry,
  VOLUME,
  type VoiceEntry,
} from './entry.ts';
import { findProgram, run, type System } from './system.ts';

const LIST_TIMEOUT_MS = 10_000;
/** A large model takes a while to load on a small machine. A step has a minute. */
const TRIAL_TIMEOUT_MS = 45_000;
const TRIAL_TEXT = 'Nexum\n';
const MAX_OPTIONS = 256;

/** The engine and where it is heard, then the voice, which is tried without a sound. */
export class VoiceFlow implements ConfigFlow {
  readonly #context: FlowContext;
  readonly #system: System;
  #outputs: Option[] = [];
  #languages: Option[] = [];
  #chosen = { name: 'Voice', output: 'default', engine: 'piper' };
  #piper: { program: string | undefined; model: string | undefined } = { program: undefined, model: undefined };

  constructor(context: FlowContext, system: System) {
    this.#context = context;
    this.#system = system;
  }

  async start(): Promise<FlowResult> {
    if (this.#system.platform !== 'linux') {
      return { type: 'abort', reason: 'not_supported', message: 'No supported speech engine on this system: Linux is needed' };
    }
    try {
      const listed = await this.#run(await findPlayer(this.#system), ['-L']);
      this.#outputs = parseOutputs(listed?.text ?? '');
    } catch (error) {
      if (!(error instanceof MissingError)) throw error;
      return { type: 'abort', reason: 'no_player', message: 'aplay was not found on the server' };
    }
    this.#piper.program = await findProgram(this.#system, 'piper');
    return this.#engineStep();
  }

  async submit(step: string, values: FormValues): Promise<FlowResult> {
    if (step === 'piper') return this.#tryPiper(String(values.program).trim(), String(values.model).trim());
    if (step === 'espeak') return this.#finish({ engine: 'espeak', language: String(values.language) });

    const { name, output, engine } = values;
    this.#chosen = { name: String(name).trim(), output: String(output), engine: String(engine) };
    if (engine === 'piper') return this.#piperStep();
    try {
      const listed = await this.#run(await findEspeak(this.#system), ['--voices']);
      this.#languages = parseLanguages(listed?.text ?? '');
    } catch (error) {
      if (!(error instanceof MissingError)) throw error;
      return this.#engineStep([{ field: 'engine', code: 'not_found', message: 'espeak-ng was not found on the server' }]);
    }
    if (this.#languages.length > 0) return this.#espeakStep();
    return this.#engineStep([{ field: 'engine', code: 'failed', message: 'espeak-ng does not work on the server' }]);
  }

  async #tryPiper(program: string, model: string): Promise<FlowResult> {
    this.#piper = { program, model };
    const refuse = (field: string, code: string, message: string) => this.#piperStep([{ field, code, message }]);
    if (!isPiperName(program)) return refuse('program', 'not_piper', 'The program must be named piper');
    if (!isModelName(model)) return refuse('model', 'not_a_model', 'The voice must be an .onnx file');
    return this.#finish({ engine: 'piper', program, model });
  }

  /** Makes the engine speak to nobody. */
  async #finish(voice: VoiceEntry['voice']): Promise<FlowResult> {
    const { name, output } = this.#chosen;
    const settings = { volume: VOLUME.default, rate: RATE.default };
    const again = (errors: FormError[]) => (voice.engine === 'piper' ? this.#piperStep(errors) : this.#espeakStep(errors));
    try {
      const engine = await prepareEngine(this.#system, { voice, output });
      const heard = await this.#run(engine.program, engine.args(settings), TRIAL_TEXT);
      // More than the header of a file without sound.
      if (!heard || heard.size <= 44) return again([{ code: 'failed', message: 'The engine could not speak with this voice' }]);
    } catch (error) {
      if (!(error instanceof MissingError)) throw error;
      return again([explain(error)]);
    }
    return { type: 'create', title: name, data: serializeEntry({ name, voice, output, ...settings }) };
  }

  #run(program: string, args: string[], input?: string) {
    const { signal } = this.#context;
    return run(this.#system, program, args, {
      signal,
      timeoutMs: input === undefined ? LIST_TIMEOUT_MS : TRIAL_TIMEOUT_MS,
      ...(input !== undefined && { input }),
    });
  }

  #engineStep(errors: FormError[] = []): FlowResult {
    const { name, output, engine } = this.#chosen;
    return {
      type: 'form',
      step: 'engine',
      title: 'Add a voice',
      fields: [
        { key: 'name', label: 'Name', type: 'text', default: name, minLength: 1, maxLength: 64, pattern: '\\S' },
        {
          key: 'engine',
          label: 'Engine',
          type: 'choice',
          default: engine,
          options: [
            { value: 'piper', label: 'Piper (natural)' },
            { value: 'espeak', label: 'eSpeak NG (light)' },
          ],
        },
        {
          key: 'output',
          label: 'Audio output',
          type: 'choice',
          default: output,
          options: [{ value: 'default', label: 'Default output' }, ...this.#outputs],
        },
      ],
      errors,
    };
  }

  #piperStep(errors: FormError[] = []): FlowResult {
    const { program, model } = this.#piper;
    return {
      type: 'form',
      step: 'piper',
      title: 'Where is Piper on the server?',
      fields: [
        { key: 'program', label: 'Path of the program', type: 'text', maxLength: 512, ...(program && { default: program }) },
        { key: 'model', label: 'Path of the voice (.onnx)', type: 'text', maxLength: 512, ...(model && { default: model }) },
      ],
      errors,
    };
  }

  #espeakStep(errors: FormError[] = []): FlowResult {
    return {
      type: 'form',
      step: 'espeak',
      title: 'Which language?',
      fields: [{ key: 'language', label: 'Language', type: 'choice', options: this.#languages }],
      errors,
    };
  }
}

function explain({ part }: MissingError): FormError {
  switch (part) {
    case 'player':
      return { code: 'no_player', message: 'aplay was not found on the server' };
    case 'program':
      return { field: 'program', code: 'not_found', message: 'Piper was not found at this path' };
    case 'model':
      return { field: 'model', code: 'not_found', message: 'The voice was not found at this path' };
    case 'config':
      return { field: 'model', code: 'no_config', message: 'The .onnx.json file of the voice is missing or unreadable' };
  }
}

/** `aplay -L`: each name, then what it is on indented lines. Those that convert the sound suit any voice. */
export function parseOutputs(text: string): Option[] {
  const lines = text.split(/\r?\n/);
  return lines
    .flatMap((value, index): Option[] => {
      if (!value.startsWith('plughw:') || !isOutput(value)) return [];
      const next = lines[index + 1] ?? '';
      const label = /^\s+\S/.test(next) ? next.trim() : value;
      return [{ value, label: label.slice(0, 128) }];
    })
    .slice(0, MAX_OPTIONS - 1);
}

/** `espeak-ng --voices`: priority, language, age and gender, name, file, other languages. */
export function parseLanguages(text: string): Option[] {
  const languages = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const [, language, name] = /^\s*\d+\s+(\S+)\s+\S*\/\S\s+(\S+)/.exec(line) ?? [];
    if (language && name && isLanguage(language) && !languages.has(language)) {
      languages.set(language, name.replaceAll('_', ' ').slice(0, 128));
    }
  }
  return [...languages].map(([value, label]) => ({ value, label })).slice(0, MAX_OPTIONS);
}
