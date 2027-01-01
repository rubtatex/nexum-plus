import type { ClientMessage, Identity, ServerMessage, TopicState } from '@nexumplus/core/api-types';
import { API_BASE, ApiError } from './client.ts';

/** The server closes with this code when the session is missing, ended or changed. */
const CLOSE_UNAUTHENTICATED = 4401;
const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 15_000;
/** Browsers do not report a connection lost silently, so it is probed. */
const PROBE_INTERVAL_MS = 20_000;

/** What can be asked besides topics. The result comes when the work is done. */
export type SocketRequest = Extract<ClientMessage, { type: 'command' | 'pattern' | 'end_pattern' | 'stop' | 'release' | 'audio_on' | 'audio_off' | 'audio_report' }>;
/** What the server asks of a page on which sound is on. */
export type AudioMessage = Extract<ServerMessage, { type: 'audio_play' | 'audio_stop' | 'audio_client' | 'audio_off' }>;
export type SocketAnswer = Extract<ServerMessage, { type: 'result'; ok: true }>;

interface Pending {
  resolve: (answer: SocketAnswer) => void;
  reject: (error: ApiError) => void;
}

export interface LiveSocketOptions {
  onSnapshot: (topic: string, state: TopicState) => void;
  onPatch: (topic: string, changes: TopicState, removed: string[]) => void;
  /** What the topic was about is gone: its values no longer mean anything. */
  onClosed: (topic: string) => void;
  onConnectionChange: (connected: boolean) => void;
  /** What the caller may do has changed. */
  onIdentity: (identity: Identity) => void;
  /** Which version answers: said once by each connection. */
  onServer: (version: string) => void;
  onAudio: (message: AudioMessage) => void;
  /** The server refused or ended the session. The socket stays closed until `connect` is called. */
  onUnauthenticated: () => void;
  createSocket?: () => WebSocket;
}

function openSocket(): WebSocket {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return new WebSocket(`${scheme}://${location.host}${API_BASE}/ws`);
}

/** Keeps one connection alive and its subscriptions in place across reconnections. */
export class LiveSocket {
  readonly #options: LiveSocketOptions;
  readonly #topics = new Map<string, { users: number }>();
  /** Requests awaiting their result, by message id. */
  readonly #pending = new Map<number, Pending>();
  /** Subscriptions awaiting their result. */
  readonly #subscribing = new Map<number, string>();
  #socket: WebSocket | undefined;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #probeTimer: ReturnType<typeof setInterval> | undefined;
  #failures = 0;
  #awaitingAnswer = false;
  #lastId = 0;

  constructor(options: LiveSocketOptions) {
    this.#options = options;
  }

  connect(): void {
    if (this.#socket) return;
    this.#cancelRetry();
    const socket = (this.#options.createSocket ?? openSocket)();
    this.#socket = socket;

    socket.addEventListener('open', () => {
      if (socket !== this.#socket) return;
      this.#failures = 0;
      this.#awaitingAnswer = false;
      this.#probeTimer = setInterval(() => this.#probe(), PROBE_INTERVAL_MS);
      this.#options.onConnectionChange(true);
      for (const topic of this.#topics.keys()) this.#sendSubscribe(topic);
    });
    socket.addEventListener('message', (event: MessageEvent<string>) => {
      if (socket === this.#socket) this.#receive(JSON.parse(event.data) as ServerMessage);
    });
    socket.addEventListener('close', (event) => {
      if (socket !== this.#socket) return;
      this.#forget();
      if (event.code === CLOSE_UNAUTHENTICATED) this.#options.onUnauthenticated();
      else this.#scheduleRetry();
    });
  }

  /** Does not wait for the next try, when there is no connection. */
  retryNow(): void {
    if (this.#retryTimer !== undefined) this.connect();
  }

  disconnect(): void {
    this.#cancelRetry();
    const socket = this.#socket;
    this.#forget();
    socket?.close();
  }

  /**
   * Returns the function that ends this use of the topic. It returns true when nobody uses the topic
   * any more, and does nothing once the server closed it.
   */
  subscribe(topic: string): () => boolean {
    const known = this.#topics.get(topic);
    const subscription = known ?? { users: 0 };
    subscription.users += 1;
    if (!known) {
      this.#topics.set(topic, subscription);
      this.#sendSubscribe(topic);
    }
    return () => {
      if (this.#topics.get(topic) !== subscription) return false;
      subscription.users -= 1;
      if (subscription.users > 0) return false;
      this.#topics.delete(topic);
      this.#send({ type: 'unsubscribe', topic });
      return true;
    };
  }

  /** Rejects with an `ApiError`: the one of the server, or `unreachable` when no answer can come. */
  request(message: SocketRequest): Promise<SocketAnswer> {
    return new Promise((resolve, reject) => {
      const id = this.#send(message);
      if (id === undefined) reject(unreachable());
      else this.#pending.set(id, { resolve, reject });
    });
  }

  #receive(message: ServerMessage): void {
    this.#awaitingAnswer = false;
    switch (message.type) {
      case 'snapshot':
        // May still arrive just after unsubscribing.
        if (this.#topics.has(message.topic)) this.#options.onSnapshot(message.topic, message.state);
        break;
      case 'patch':
        if (this.#topics.has(message.topic)) {
          this.#options.onPatch(message.topic, message.changes, message.removed);
        }
        break;
      case 'closed':
        this.#close(message.topic);
        break;
      case 'identity':
        this.#options.onIdentity(message.identity);
        break;
      case 'server':
        this.#options.onServer(message.version);
        break;
      case 'audio_play':
      case 'audio_stop':
      case 'audio_client':
      case 'audio_off':
        this.#options.onAudio(message);
        break;
      case 'result':
        this.#settle(message);
        break;
    }
  }

  /** Results come in any order: the id tells which message each one answers. */
  #settle(result: Extract<ServerMessage, { type: 'result' }>): void {
    const id = Number(result.id);
    const pending = this.#pending.get(id);
    const topic = this.#subscribing.get(id);
    this.#pending.delete(id);
    this.#subscribing.delete(id);
    if (result.ok) {
      pending?.resolve(result);
      return;
    }
    const { code, message, refusal } = result.error;
    if (pending) {
      pending.reject(new ApiError(0, code, message, { refusal }));
      return;
    }
    console.warn(`Live updates: ${code}, ${message}`);
    if (topic !== undefined) this.#close(topic);
  }

  #close(topic: string): void {
    if (this.#topics.delete(topic)) this.#options.onClosed(topic);
  }

  #sendSubscribe(topic: string): void {
    const id = this.#send({ type: 'subscribe', topic });
    if (id !== undefined) this.#subscribing.set(id, topic);
  }

  /** Returns the id of the message, or undefined when there is no connection. */
  #send(message: ClientMessage): number | undefined {
    // Subscriptions made while disconnected are sent on opening.
    if (this.#socket?.readyState !== WebSocket.OPEN) return undefined;
    const id = (this.#lastId += 1);
    this.#socket.send(JSON.stringify({ id, ...message }));
    return id;
  }

  #probe(): void {
    if (this.#awaitingAnswer) {
      // Closing a dead connection can take minutes: drop it now.
      const socket = this.#socket;
      this.#forget();
      socket?.close();
      this.#scheduleRetry();
      return;
    }
    this.#awaitingAnswer = true;
    this.#send({ type: 'ping' });
  }

  #forget(): void {
    clearInterval(this.#probeTimer);
    this.#socket = undefined;
    this.#subscribing.clear();
    const lost = [...this.#pending.values()];
    this.#pending.clear();
    this.#options.onConnectionChange(false);
    for (const { reject } of lost) reject(unreachable());
  }

  #cancelRetry(): void {
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
  }

  #scheduleRetry(): void {
    const delay = Math.min(RETRY_MIN_MS * 2 ** this.#failures, RETRY_MAX_MS);
    this.#failures += 1;
    // Spread out, so that several browsers do not all come back at once after a restart.
    this.#retryTimer = setTimeout(() => this.connect(), delay * (0.75 + Math.random() / 2));
  }
}

function unreachable(): ApiError {
  return new ApiError(0, 'unreachable', 'Not connected');
}
