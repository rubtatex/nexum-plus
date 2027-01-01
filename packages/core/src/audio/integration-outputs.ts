import type { AudioFormat, AudioOutput, AudioOutputHandle } from '@nexumplus/sdk';
import { generateSecret, hashSecret } from '../access/secrets.ts';
import { API_PREFIX } from '../api/prefix.ts';
import type { EntryRecord } from '../storage/storage.ts';
import { deferEnd, OutputFailure, type Playback } from './playback.ts';
import type { SharedSamples } from './shared-samples.ts';

const OUTPUT_KEY = /^[a-z0-9_]{1,64}$/;
const MAX_NAME_LENGTH = 128;
/** An integration that does not answer must not keep a stop waiting. */
const STOP_TIMEOUT_MS = 1_000;

export const integrationOutputId = (entryId: string, key: string) => `integration:${entryId}:${key}`;

interface Registered {
  readonly id: string;
  readonly integration: string;
  readonly output: AudioOutput;
  name: string;
  isAvailable: boolean;
  /** How to end each thing it plays. */
  readonly leaving: Set<() => Promise<void>>;
}

interface IntegrationOutputsOptions {
  /** `http://192.0.2.5:80`, as a machine of the network reaches this server. */
  getAddress: (peer?: string) => string;
  onChange: () => void;
}

/** The outputs that entries of integrations bring, and the addresses their speakers read from. */
export class IntegrationOutputs {
  readonly #options: IntegrationOutputsOptions;
  readonly #outputs = new Map<string, Registered>();
  /** By the hash of the key in the address. */
  readonly #shared = new Map<string, { samples: SharedSamples; format: AudioFormat }>();

  constructor(options: IntegrationOutputsOptions) {
    this.#options = options;
  }

  list(): Omit<Registered, 'output' | 'leaving'>[] {
    return [...this.#outputs.values()];
  }

  add({ id: entryId, integrationId }: EntryRecord, output: AudioOutput): AudioOutputHandle {
    if (!OUTPUT_KEY.test(output.key)) throw new Error(`"${output.key}" is not a valid key for an output`);
    const id = integrationOutputId(entryId, output.key);
    if (this.#outputs.has(id)) throw new Error(`The output "${output.key}" is added twice`);
    const added: Registered = { id, integration: integrationId, output, name: toName(output.name), isAvailable: true, leaving: new Set() };
    this.#outputs.set(id, added);
    this.#options.onChange();
    const change = (work: () => void) => {
      if (this.#outputs.get(id) !== added) return;
      work();
      this.#options.onChange();
    };
    return {
      id,
      setAvailable: (isAvailable) => {
        if (added.isAvailable !== isAvailable) change(() => (added.isAvailable = isAvailable));
      },
      rename: (name) => change(() => (added.name = toName(name))),
      remove: () =>
        change(() => {
          this.#outputs.delete(id);
          void this.#leave(added);
        }),
    };
  }

  /** Resolves once those of this entry are silent. */
  async removeEntry(entryId: string): Promise<void> {
    const own = [...this.#outputs.values()].filter(({ id }) => id.startsWith(integrationOutputId(entryId, '')));
    if (own.length === 0) return;
    for (const { id } of own) this.#outputs.delete(id);
    this.#options.onChange();
    await Promise.all(own.map((registered) => this.#leave(registered)));
  }

  async #leave({ leaving }: Registered): Promise<void> {
    await Promise.all([...leaving].map((leave) => leave()));
  }

  /** The address it can give to a speaker works as long as this sound lasts on this output. */
  play(id: string, format: AudioFormat, samples: SharedSamples): Playback {
    const registered = this.#outputs.get(id);
    if (!registered?.isAvailable) throw new OutputFailure('unavailable', 'This output cannot be reached');
    const { ended, end, fail } = deferEnd();
    let isOver = false;
    let key: string | undefined;
    const getUrl = (peer?: string): string => {
      if (isOver) throw new Error('This sound is over');
      if (key === undefined) {
        key = generateSecret('nxa');
        this.#shared.set(hashSecret(key), { samples, format });
      }
      return `${this.#options.getAddress(peer)}${API_PREFIX}/audio/shared/${key}.wav`;
    };
    const playback = (async () => registered.output.play({ format, openSamples: () => samples.open(), getUrl }))();

    const silence = async () => {
      isOver = true;
      let timer: NodeJS.Timeout | undefined;
      const stopping = playback.then((started) => started.stop());
      const late = new Promise((resolve) => (timer = setTimeout(resolve, STOP_TIMEOUT_MS)));
      await Promise.race([stopping, late]).catch(() => {});
      clearTimeout(timer);
    };
    const leave = () => {
      fail(new OutputFailure('unavailable', 'This output went away'));
      return silence();
    };
    registered.leaving.add(leave);
    playback
      .then((started) => started.ended)
      .then(end, (error: unknown) => fail(new OutputFailure('failed', error instanceof Error ? error.message : String(error))));
    const forget = () => {
      isOver = true;
      registered.leaving.delete(leave);
      if (key !== undefined) this.#shared.delete(hashSecret(key));
    };
    ended.then(forget, forget);
    return {
      ended,
      stop: async () => {
        await silence();
        end();
      },
    };
  }

  findShared(key: string): { samples: SharedSamples; format: AudioFormat } | undefined {
    return this.#shared.get(hashSecret(key));
  }
}

const toName = (name: string) => name.trim().slice(0, MAX_NAME_LENGTH) || '?';
