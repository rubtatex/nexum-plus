import { randomBytes } from 'node:crypto';
import type { AudioFormat } from '@nexumplus/sdk';
import type { Auth } from '../access/accounts.ts';
import { ApiError } from '../api/errors.ts';
import { API_PREFIX } from '../api/prefix.ts';
import type { ServerMessage } from '../realtime/protocol.ts';
import type { AudioClientRecord, AudioClientRepository } from '../storage/storage.ts';
import { deferEnd, OutputFailure, type OutputFailureCode, type Playback } from './playback.ts';
import type { SharedSamples } from './shared-samples.ts';

/** Of one account. Beyond, the one away for longest that nothing names makes room. */
const MAX_CLIENTS = 50;
export const CLIENT_ID = /^[\w-]{16,64}$/;
export const CLIENT_NAME_LENGTH = 64;

export interface ClientView extends AudioClientRecord {
  /** Whether it would play a sound now. */
  isConnected: boolean;
}

/** One connection on which someone turned sound on. */
export interface Listener {
  readonly client: string;
  /** Changes whether the browser lets it play without another click. */
  setReady: (isReady: boolean) => void;
  report: (stream: string, state: 'started' | 'ended' | 'failed', reason: 'blocked' | 'failed') => void;
  /** Sound was turned off, or the connection is gone. What it was playing has failed. */
  leave: () => void;
}

interface Tab {
  readonly client: string;
  readonly credential: string;
  readonly send: (message: ServerMessage) => void;
  readonly streams: Map<string, Stream>;
  isReady: boolean;
}

interface Stream {
  readonly samples: SharedSamples;
  readonly format: AudioFormat;
  readonly onStarted: () => void;
  readonly end: () => void;
  readonly fail: (failure: OutputFailure) => void;
}

interface ClientsOptions {
  repository: AudioClientRepository;
  /** Whether someone chose it, even away. */
  isChosen: (id: string) => boolean;
  onChange: () => void;
}

/**
 * Browsers and apps that can be listened to. Each has an id it chose at random and an account it belongs to: another account
 * cannot take its place. Several tabs of one browser are one client, and one of them plays.
 */
export class AudioClients {
  readonly #repository: AudioClientRepository;
  readonly #isChosen: ClientsOptions['isChosen'];
  readonly #onChange: () => void;
  /** The latest to come is the last one. */
  readonly #tabs = new Set<Tab>();

  constructor({ repository, isChosen, onChange }: ClientsOptions) {
    this.#repository = repository;
    this.#isChosen = isChosen;
    this.#onChange = onChange;
  }

  list(): ClientView[] {
    const connected = new Set([...this.#tabs].map(({ client }) => client));
    return this.#repository.list().map((record) => ({ ...record, isConnected: connected.has(record.id) }));
  }

  get(id: string): AudioClientRecord {
    const record = this.#repository.get(id);
    if (!record) throw new ApiError(404, 'unknown_audio_client', 'No such browser or app');
    return record;
  }

  /** `name` only counts the first time: it may have been renamed since. */
  enter(auth: Auth, { client, name, isReady }: { client: string; name: string; isReady: boolean }, send: Tab['send']): Listener & { name: string } {
    const now = Date.now();
    let record = this.#repository.get(client);
    if (record && record.userId !== auth.user.id) {
      throw new ApiError(409, 'audio_client_taken', 'This id is that of another account: choose another one at random');
    }
    if (record) this.#repository.noteSeen(client, now);
    else {
      this.#makeRoom(auth.user.id);
      record = { id: client, name: name.trim(), userId: auth.user.id, createdAt: now, lastSeenAt: now };
      this.#repository.insert(record);
    }
    const tab: Tab = { client, credential: keyOf(auth), send, streams: new Map(), isReady };
    this.#tabs.add(tab);
    this.#onChange();
    return {
      client,
      name: record.name,
      setReady: (ready) => void (tab.isReady = ready),
      report: (id, state, reason) => this.#note(tab, id, state, reason),
      leave: () => {
        if (!this.#tabs.has(tab)) return;
        this.#drop(tab);
        this.#repository.noteSeen(client, Date.now());
        this.#onChange();
      },
    };
  }

  rename(auth: Auth, id: string, name: string): ClientView {
    const { userId } = this.get(id);
    if (userId !== auth.user.id && !auth.permissions.has('system.manage')) {
      throw new ApiError(403, 'forbidden', 'Needs the permission system.manage');
    }
    this.#repository.updateName(id, name.trim());
    for (const tab of this.#tabsOf(id)) tab.send({ type: 'audio_client', client: id, name: name.trim() });
    this.#onChange();
    return this.list().find((client) => client.id === id)!;
  }

  /** Turns sound off there too, if it is connected. Otherwise it comes back as a new one when it does. */
  forget(id: string): void {
    this.get(id);
    this.#repository.delete(id);
    for (const tab of this.#tabsOf(id)) {
      this.#drop(tab);
      tab.send({ type: 'audio_off' });
    }
    this.#onChange();
  }

  /** On the tab the browser lets play, otherwise on the latest. */
  play(id: string, format: AudioFormat, samples: SharedSamples, onStarted: () => void): Playback {
    const tabs = this.#tabsOf(id);
    const tab = tabs.findLast(({ isReady }) => isReady) ?? tabs.at(-1);
    if (!tab) throw new OutputFailure('unavailable', 'It is not connected');
    const stream = randomBytes(16).toString('base64url');
    const { ended, end, fail } = deferEnd();
    tab.streams.set(stream, { samples, format, onStarted, end, fail });
    tab.send({ type: 'audio_play', stream, url: `${API_PREFIX}/audio/streams/${stream}` });
    return {
      ended,
      stop: async () => {
        if (tab.streams.delete(stream)) tab.send({ type: 'audio_stop', stream });
        end();
      },
    };
  }

  /** Only for whoever signed in as the connection it was meant for did. */
  findStream(id: string, auth: Auth): Pick<Stream, 'samples' | 'format'> | undefined {
    const tab = [...this.#tabs].find(({ streams }) => streams.has(id));
    return tab?.credential === keyOf(auth) ? tab.streams.get(id) : undefined;
  }

  #note(tab: Tab, id: string, state: 'started' | 'ended' | 'failed', reason: Extract<OutputFailureCode, 'blocked' | 'failed'>): void {
    // It may have been stopped meanwhile.
    const stream = tab.streams.get(id);
    if (!stream) return;
    if (state === 'started') {
      stream.onStarted();
      return;
    }
    tab.streams.delete(id);
    if (state === 'ended') stream.end();
    else stream.fail(new OutputFailure(reason, reason === 'blocked' ? 'The browser refused to play' : 'It could not play'));
  }

  #drop(tab: Tab): void {
    this.#tabs.delete(tab);
    for (const { fail } of tab.streams.values()) fail(new OutputFailure('unavailable', 'It went away'));
    tab.streams.clear();
  }

  #tabsOf(id: string): Tab[] {
    return [...this.#tabs].filter(({ client }) => client === id);
  }

  #makeRoom(userId: string): void {
    const own = this.list().filter((client) => client.userId === userId);
    if (own.length < MAX_CLIENTS) return;
    const [oldest] = own.filter(({ id, isConnected }) => !isConnected && !this.#isChosen(id)).sort((one, other) => one.lastSeenAt - other.lastSeenAt);
    if (!oldest) throw new ApiError(409, 'too_many_audio_clients', `At most ${MAX_CLIENTS} browsers and apps per account`);
    this.#repository.delete(oldest.id);
  }
}

const keyOf = ({ credential }: Auth) => `${credential.kind}:${credential.id}`;
