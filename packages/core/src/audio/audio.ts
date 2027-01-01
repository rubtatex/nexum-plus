import type { AudioFormat, DeviceHandle, EntryAudio, Sound, SoundHandle } from '@nexumplus/sdk';
import type { FastifyBaseLogger } from 'fastify';
import type { AddressInfo } from 'node:net';
import type { Readable } from 'node:stream';
import type { Auth } from '../access/accounts.ts';
import { ApiError } from '../api/errors.ts';
import type { Device } from '../devices/device.ts';
import type { DeviceRegistry } from '../devices/registry.ts';
import type { StateStore, TopicWriter } from '../state/state-store.ts';
import type { TopicState } from '../state/topic-state.ts';
import type { EntryRecord, Storage } from '../storage/storage.ts';
import { addressFor } from './address.ts';
import { AudioClients } from './clients.ts';
import { IntegrationOutputs } from './integration-outputs.ts';
import { OutputFailure, type OutputFailureCode, type Playback } from './playback.ts';
import { PlayingSound, type PlayingSoundOptions } from './playing-sound.ts';
import { DEFAULT_DEVICE, ServerOutputs } from './server-outputs.ts';
import type { SharedSamples } from './shared-samples.ts';
import type { AudioSystem } from './system.ts';
import { createTestTone } from './tone.ts';
import { WAV_HEADER_BYTES, wavHeader } from './wav.ts';

export const AUDIO_TOPIC = 'audio';
/** Among the settings: what someone chose, null or absent otherwise. */
export const AUDIO_DEFAULT_SETTING = 'audio-default';
/** The target that stands for every client connected with sound on when a sound starts. */
export const EVERY_CLIENT = 'clients';

const SERVER = 'server:';
const CLIENT = 'client:';
const INTEGRATION = 'integration:';
const SAMPLE_RATES = { min: 4_000, max: 192_000 };
const MAX_CHANNELS = 8;
/** An output that never says it has finished must not keep a test waiting. */
const TEST_TIMEOUT_MS = 10_000;

export type OutputKind = 'server' | 'client' | 'integration';

export interface OutputView {
  id: string;
  kind: OutputKind;
  name: string;
  available: boolean;
  /** The integration that brings it: its name is then one of its texts. */
  integration: string | null;
}

/** What a stream or the address of a speaker answers with. */
export interface WavStream {
  body: Readable;
  /** In bytes, header included, when the sound is already complete. */
  length: number | undefined;
}

/** Where a test was not heard. */
export interface TestFailure {
  output: string;
  reason: OutputFailureCode;
}

/** What one setup of an entry plays and brings. */
export interface AudioScope {
  audio: EntryAudio;
  /** Stops its sounds and takes its outputs away. */
  close: () => Promise<void>;
}

export interface AudioOptions {
  storage: Storage;
  devices: DeviceRegistry;
  state: StateStore;
  log: FastifyBaseLogger;
  /** Without it, the machine has no output. */
  system: AudioSystem | undefined;
  /** Throws while nothing may start. */
  requireRunning: () => void;
  /** Null while it does not listen. */
  getAddress: () => AddressInfo | null;
}

/**
 * Outputs, and what is played on them. A source says what to play for which device; people choose where that device is heard.
 * An output plays one sound at a time: the latest asked for takes the place of the other, whoever plays it.
 */
export class Audio {
  readonly clients: AudioClients;
  readonly #storage: Storage;
  readonly #devices: DeviceRegistry;
  readonly #state: StateStore;
  readonly #topic: TopicWriter;
  readonly #log: FastifyBaseLogger;
  readonly #requireRunning: () => void;
  readonly #server: ServerOutputs;
  readonly #integrations: IntegrationOutputs;
  /** With their rank: the higher was asked for later. */
  readonly #sounds = new Map<PlayingSound, number>();
  #count = 0;
  /** The one each output plays, or is about to. */
  readonly #playedOn = new Map<string, PlayingSound>();
  /** The one whose outputs a device shows. */
  readonly #latest = new Map<string, PlayingSound>();
  #isClosed = false;

  constructor({ storage, devices, state, log, system, requireRunning, getAddress }: AudioOptions) {
    this.#storage = storage;
    this.#devices = devices;
    this.#state = state;
    this.#log = log;
    this.#requireRunning = requireRunning;
    this.#topic = state.define({ name: AUDIO_TOPIC, permission: 'devices.view' });
    this.#server = new ServerOutputs(system, log);
    const onChange = () => this.#publish();
    this.clients = new AudioClients({
      repository: storage.audioClients,
      isChosen: (id) => this.#listChosen().has(CLIENT + id),
      onChange: () => this.refreshTargets(),
    });
    this.#integrations = new IntegrationOutputs({
      onChange,
      getAddress: (peer) => {
        const address = getAddress();
        if (!address) throw new Error('The server is not listening yet');
        return addressFor(address, peer);
      },
    });
    this.#publish();
  }

  /** Looks at what the machine has, which takes a moment. */
  start(): void {
    void this.refresh();
  }

  async refresh(): Promise<void> {
    await this.#server.refresh();
    this.#publish();
  }

  // --- Outputs and choices

  /** Those there are, and those someone chose that are not there at the moment. */
  list(): OutputView[] {
    const present: OutputView[] = [
      ...this.#server.list().map(({ device, name }): OutputView => ({ id: SERVER + device, kind: 'server', name, available: true, integration: null })),
      ...this.clients.list().map(({ id, name, isConnected }): OutputView => ({ id: CLIENT + id, kind: 'client', name, available: isConnected, integration: null })),
      ...this.#integrations
        .list()
        .map(({ id, name, isAvailable, integration }): OutputView => ({ id, kind: 'integration', name, available: isAvailable, integration })),
    ];
    const known = new Set([EVERY_CLIENT, ...present.map(({ id }) => id)]);
    const entries = new Map(this.#storage.entries.list().map((entry) => [entry.id, entry]));
    const missing = [...this.#listChosen()].flatMap((id): OutputView[] => {
      if (known.has(id)) return [];
      if (id.startsWith(SERVER)) return [{ id, kind: 'server', name: id.slice(SERVER.length), available: false, integration: null }];
      const entry = entries.get(entryOf(id));
      return entry ? [{ id, kind: 'integration', name: entry.title, available: false, integration: null }] : [];
    });
    return [...present, ...missing];
  }

  /** `targets` is what counts, chosen or not. */
  readDefault(): { targets: string[]; isChosen: boolean } {
    const chosen = this.#storage.settings.get(AUDIO_DEFAULT_SETTING) as string[] | null | undefined;
    if (chosen) return { targets: chosen, isChosen: true };
    return { targets: [this.#server.has(DEFAULT_DEVICE) ? SERVER + DEFAULT_DEVICE : EVERY_CLIENT], isChosen: false };
  }

  /** Null: what the server uses by itself. */
  setDefault(targets: string[] | null): void {
    this.#requireKnown(targets);
    this.#storage.settings.set(AUDIO_DEFAULT_SETTING, targets);
    this.#publish();
  }

  /** Null: like the server. */
  setDeviceTargets(id: string, targets: string[] | null): Device {
    if (!this.#devices.get(id).descriptor.playsAudio) throw new ApiError(400, 'no_sound', 'This device makes no sound');
    this.#requireKnown(targets);
    const device = this.#devices.setAudioTargets(id, targets);
    this.#publish();
    return device;
  }

  /** Forgets choices of what is gone for good: a client that was forgotten, an entry that was removed. */
  refreshTargets(): void {
    const clients = new Set(this.#storage.audioClients.list().map(({ id }) => id));
    const entries = new Set(this.#storage.entries.list().map(({ id }) => id));
    const isGone = (id: string) =>
      (id.startsWith(CLIENT) && !clients.has(id.slice(CLIENT.length))) || (id.startsWith(INTEGRATION) && !entries.has(entryOf(id)));
    const gone = new Set([...this.#listChosen()].filter(isGone));
    if (gone.size > 0) {
      this.#devices.dropAudioTargets(gone);
      const { targets, isChosen } = this.readDefault();
      const kept = targets.filter((id) => !gone.has(id));
      if (isChosen) this.#storage.settings.set(AUDIO_DEFAULT_SETTING, kept.length > 0 ? kept : null);
    }
    this.#publish();
  }

  #listChosen(): Set<string> {
    const { targets, isChosen } = this.readDefault();
    return new Set([...(isChosen ? targets : []), ...this.#storage.devices.listAudioTargets().flatMap((choice) => choice.targets)]);
  }

  #requireKnown(targets: string[] | null): void {
    const known = new Set([EVERY_CLIENT, ...this.list().map(({ id }) => id)]);
    const unknown = targets?.find((id) => !known.has(id));
    if (unknown !== undefined) throw new ApiError(400, 'unknown_output', `No such output: ${unknown}`);
  }

  #publish(): void {
    const { targets, isChosen } = this.readDefault();
    const next: TopicState = { defaultChosen: isChosen };
    for (const id of targets) next[`default.${id}`] = true;
    for (const { id, ...output } of this.list()) for (const [field, value] of Object.entries(output)) next[`${id}.${field}`] = value;
    for (const key of Object.keys(this.#state.read(AUDIO_TOPIC) ?? {})) if (!(key in next)) this.#topic.delete(key);
    this.#topic.update(next);
  }

  // --- Playing

  createScope(entry: EntryRecord): AudioScope {
    const own = new Set<PlayingSound>();
    let isOpen = true;
    const requireOpen = () => {
      if (!isOpen) throw new Error('This entry is no longer active');
    };
    return {
      audio: {
        play: (handle, sound) => {
          requireOpen();
          const playing = this.#play(this.#requireSource(entry, handle), sound, () => own.delete(playing));
          own.add(playing);
          return toHandle(playing);
        },
        addOutput: (output) => {
          requireOpen();
          return this.#integrations.add(entry, output);
        },
      },
      close: async () => {
        isOpen = false;
        await Promise.all([...[...own].map((sound) => sound.stop()), this.#integrations.removeEntry(entry.id)]);
      },
    };
  }

  /** Every sound, on every output. */
  async stopAll(): Promise<void> {
    await Promise.all([...this.#sounds.keys()].map((sound) => sound.stop()));
  }

  /**
   * A short tone on these outputs, or on the default ones: a sound like any other. Resolves once it was heard, with those it
   * was not heard on.
   */
  async test(targets: string[] | null): Promise<TestFailure[]> {
    this.#requireKnown(targets);
    const failures: TestFailure[] = [];
    const playing = this.#start(createTestTone(), {
      resolve: () => this.#resolve(() => targets ?? this.readDefault().targets),
      onState: () => {},
      onFailure: (output, failure) => {
        failures.push({ output, reason: failure.code });
        this.#log.warn({ err: failure, output }, 'a test sound was not played');
      },
      onEnd: () => {},
    });
    const timer = setTimeout(() => void playing.stop(), TEST_TIMEOUT_MS);
    // Each failure is told: that all of them failed says nothing more.
    await playing.ended.catch(() => {});
    clearTimeout(timer);
    return failures;
  }

  async close(): Promise<void> {
    this.#isClosed = true;
    await this.stopAll();
  }

  /** For a client it was meant for. */
  openStream(id: string, auth: Auth): WavStream {
    return toWav(this.clients.findStream(id, auth));
  }

  /** For whoever was given its address. */
  openShared(key: string): WavStream {
    return toWav(this.#integrations.findShared(key));
  }

  #requireSource(entry: EntryRecord, { id }: DeviceHandle): Device {
    const device = this.#devices.find(id);
    if (device?.entryId !== entry.id) throw new Error(`"${id}" is not a device of this entry`);
    if (!device.descriptor.playsAudio) throw new Error(`The description of "${id}" does not say that it plays audio`);
    return device;
  }

  #play(device: Device, sound: Sound, onEnd: () => void): PlayingSound {
    const playing: PlayingSound = this.#start(sound, {
      resolve: () => this.#resolve(() => device.audioTargets ?? this.readDefault().targets),
      // Only of the latest: two sounds on one output would contradict each other.
      onState: (output, state) => {
        if (this.#latest.get(device.id) === playing) device.setSoundState(output, state);
      },
      onFailure: (output, failure) => this.#log.warn({ err: failure, device: device.id, output }, 'a sound was not played'),
      onEnd: () => {
        if (this.#latest.get(device.id) === playing) {
          this.#latest.delete(device.id);
          device.settleSoundStates();
        }
        onEnd();
      },
    });
    device.clearSoundStates();
    this.#latest.set(device.id, playing);
    return playing;
  }

  /** Throws when it is refused. */
  #start(sound: Sound, options: Pick<PlayingSoundOptions, 'resolve' | 'onState' | 'onFailure' | 'onEnd'>): PlayingSound {
    try {
      requireFormat(sound.format);
      if (this.#isClosed) throw new Error('The server is stopping');
      this.#requireRunning();
    } catch (error) {
      sound.samples.destroy();
      throw error;
    }
    const playing: PlayingSound = new PlayingSound(sound, {
      ...options,
      take: (output) => this.#take(output, playing),
      release: (output) => {
        if (this.#playedOn.get(output) === playing) this.#playedOn.delete(output);
      },
      open: (output, { format, samples }, onStarted) => this.#open(output, format, samples, onStarted),
      onEnd: () => {
        this.#sounds.delete(playing);
        options.onEnd();
      },
    });
    this.#count += 1;
    this.#sounds.set(playing, this.#count);
    return playing;
  }

  async #take(output: string, sound: PlayingSound): Promise<boolean> {
    const former = this.#playedOn.get(output);
    // Finding its outputs may have taken this one longer.
    if (former && this.#rankOf(former) > this.#rankOf(sound)) return false;
    this.#playedOn.set(output, sound);
    await former?.giveWay(output);
    return true;
  }

  #rankOf(sound: PlayingSound): number {
    return this.#sounds.get(sound) ?? 0;
  }

  async #resolve(readTargets: () => string[]): Promise<string[]> {
    // The server may have just started. A card may have been plugged in since it was last looked at.
    await this.#server.settled();
    const targets = readTargets();
    if (targets.some((id) => id.startsWith(SERVER) && !this.#server.has(id.slice(SERVER.length)))) await this.refresh();
    const connected = this.clients.list().filter(({ isConnected }) => isConnected).map(({ id }) => CLIENT + id);
    const resolved = new Set(targets.flatMap((id) => (id === EVERY_CLIENT ? connected : [id])));
    // Nobody is there to hear it: that is only a failure when it was meant for no one else.
    return resolved.size > 0 ? [...resolved] : [EVERY_CLIENT];
  }

  async #open(output: string, format: AudioFormat, samples: SharedSamples, onStarted: () => void): Promise<Playback> {
    if (output.startsWith(CLIENT)) return this.clients.play(output.slice(CLIENT.length), format, samples, onStarted);
    let playback: Playback;
    if (output.startsWith(INTEGRATION)) playback = this.#integrations.play(output, format, samples);
    else if (output === EVERY_CLIENT) throw new OutputFailure('unavailable', 'No browser or app is connected with sound on');
    else {
      const device = output.slice(SERVER.length);
      if (!this.#server.has(device)) throw new OutputFailure('unavailable', `The server has no output "${device}"`);
      playback = await this.#server.play(device, format, samples);
    }
    onStarted();
    return playback;
  }
}

const entryOf = (output: string) => output.split(':')[1] ?? '';

/** Not the sound itself: an integration has no use for the rest. */
const toHandle = (sound: PlayingSound): SoundHandle => ({ stop: () => sound.stop(), ended: sound.ended });

function requireFormat({ encoding, sampleRate, channels }: AudioFormat): void {
  const isRate = Number.isInteger(sampleRate) && sampleRate >= SAMPLE_RATES.min && sampleRate <= SAMPLE_RATES.max;
  const isCount = Number.isInteger(channels) && channels >= 1 && channels <= MAX_CHANNELS;
  if ((encoding as string) !== 's16le' || !isRate || !isCount) throw new TypeError('This format of sound is not supported');
}

function toWav(found: { samples: SharedSamples; format: AudioFormat } | undefined): WavStream {
  if (!found) throw new ApiError(404, 'unknown_stream', 'No such sound, or it is over');
  const { samples, format } = found;
  const { length } = samples;
  return { body: samples.open(wavHeader(format, length)), length: length === undefined ? undefined : length + WAV_HEADER_BYTES };
}
