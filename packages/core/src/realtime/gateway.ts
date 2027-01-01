import type { FastifyBaseLogger } from 'fastify';
import { WebSocket } from 'ws';
import { requireTokenKind, type Accounts, type Auth } from '../access/accounts.ts';
import type { Permission } from '../access/permissions.ts';
import { ApiError } from '../api/errors.ts';
import { toIdentity } from '../api/serialize.ts';
import type { AudioClients, Listener } from '../audio/clients.ts';
import type { Automations } from '../automations/automations.ts';
import type { Dashboards } from '../dashboards/dashboards.ts';
import type { Commands } from '../devices/commands.ts';
import type { DeviceRegistry } from '../devices/registry.ts';
import type { GeneralStop } from '../safety/general-stop.ts';
import type { StateStore } from '../state/state-store.ts';
import { VERSION } from '../version.ts';
import { accessTopic, automationsTopic, dashboardsTopic, PersonalTopic, type PersonalTopicDefinition } from './personal-topics.ts';
import {
  CLOSE_UNAUTHENTICATED,
  parseClientMessage,
  type ClientMessage,
  type MessageId,
  type ServerMessage,
} from './protocol.ts';

const MAX_SUBSCRIPTIONS = 500;
/** A client this far behind is dropped; it gets a fresh snapshot when it reconnects. */
const MAX_BUFFERED_BYTES = 1024 * 1024;

export interface GatewayOptions {
  state: StateStore;
  accounts: Accounts;
  devices: DeviceRegistry;
  dashboards: Dashboards;
  automations: Automations;
  commands: Commands;
  generalStop: GeneralStop;
  audioClients: AudioClients;
  log: FastifyBaseLogger;
  /** How long a client may stay connected without authenticating. */
  authTimeoutMs?: number;
  heartbeatMs?: number;
}

interface Connection {
  readonly socket: WebSocket;
  readonly subscriptions: Map<string, () => void>;
  /** What the caller may do at the moment. */
  auth: Auth | undefined;
  /** The topics of its own it is subscribed to, by name. */
  readonly personal: Map<string, PersonalTopic>;
  /** Present while sound is on there. */
  listener: Listener | undefined;
  authTimer: NodeJS.Timeout | undefined;
  isAlive: boolean;
}

/** Exposes the state store and commands to clients over WebSocket. */
export class RealtimeGateway {
  readonly #state: StateStore;
  readonly #accounts: Accounts;
  readonly #personalTopics: ReadonlyMap<string, PersonalTopicDefinition>;
  readonly #commands: Commands;
  readonly #generalStop: GeneralStop;
  readonly #audioClients: AudioClients;
  readonly #log: FastifyBaseLogger;
  readonly #authTimeoutMs: number;
  readonly #heartbeatMs: number;
  readonly #connections = new Set<Connection>();
  #heartbeat: NodeJS.Timeout | undefined;

  constructor(options: GatewayOptions) {
    this.#state = options.state;
    this.#accounts = options.accounts;
    const personal = [accessTopic(options.devices), dashboardsTopic(options.dashboards), automationsTopic(options.automations)];
    this.#personalTopics = new Map(personal.map((definition) => [definition.name, definition]));
    this.#commands = options.commands;
    this.#generalStop = options.generalStop;
    this.#audioClients = options.audioClients;
    this.#log = options.log;
    this.#authTimeoutMs = options.authTimeoutMs ?? 5_000;
    this.#heartbeatMs = options.heartbeatMs ?? 30_000;
    this.#accounts.onAccessChange((userId) => {
      for (const connection of [...this.#connections]) {
        if (connection.auth?.user.id === userId) this.#renewAccess(connection);
      }
    });
    // What it may do depends on them, and restrictions that name a device go away with it.
    options.devices.onChange(() => {
      for (const connection of [...this.#connections]) this.#renewAccess(connection);
    });
    options.dashboards.onChange(() => {
      for (const { auth, personal } of this.#connections) if (auth) personal.get('dashboards')?.update(auth);
    });
    options.automations.onChange(() => {
      for (const { auth, personal } of this.#connections) if (auth) personal.get('automations')?.update(auth);
    });
  }

  /** Takes over an open socket. `auth` is set when the upgrade request carried a valid session. */
  accept(socket: WebSocket, auth: Auth | undefined): void {
    const connection: Connection = {
      socket,
      subscriptions: new Map(),
      auth,
      personal: new Map(),
      listener: undefined,
      authTimer: undefined,
      isAlive: true,
    };
    if (auth) this.#send(connection, { type: 'server', version: VERSION });
    else connection.authTimer = setTimeout(() => this.#reject(connection), this.#authTimeoutMs);
    this.#connections.add(connection);
    this.#heartbeat ??= setInterval(() => this.#checkConnections(), this.#heartbeatMs);

    socket.on('pong', () => {
      connection.isAlive = true;
    });
    socket.on('close', () => this.#release(connection));
    socket.on('message', (data: Buffer, isBinary) => {
      if (isBinary) socket.close(1003, 'text messages only');
      else this.#receive(connection, data.toString('utf8'));
    });
  }

  /** Asks clients to leave, then cuts those that do not. */
  close(): void {
    for (const connection of [...this.#connections]) {
      const { socket } = connection;
      this.#release(connection);
      socket.close(1001, 'server stopping');
      setTimeout(() => socket.terminate(), 500).unref();
    }
  }

  #receive(connection: Connection, text: string): void {
    // Messages may still arrive while the socket is closing.
    if (!this.#connections.has(connection)) return;
    const message = parseClientMessage(text);
    if (!message) {
      this.#fail(connection, undefined, 'invalid_message', 'Not a valid message');
      return;
    }
    if (message.type === 'auth') {
      this.#authenticate(connection, message);
      return;
    }
    if (!connection.auth) {
      this.#fail(connection, message.id, 'unauthenticated', 'Authenticate first');
      this.#reject(connection);
      return;
    }
    const { auth } = connection;
    // The timer that ends the connection may be a little late.
    if (auth.expiresAt !== null && auth.expiresAt <= Date.now()) {
      this.#renewAccess(connection);
      return;
    }
    switch (message.type) {
      case 'subscribe':
        this.#subscribe(connection, auth, message.topic, message.id);
        break;
      case 'unsubscribe':
        connection.subscriptions.get(message.topic)?.();
        connection.subscriptions.delete(message.topic);
        connection.personal.delete(message.topic);
        this.#succeed(connection, message.id);
        break;
      case 'command':
        void this.#answer(connection, message.id, async () => ({
          command: await this.#commands.execute(auth, message),
        }));
        break;
      case 'pattern':
        void this.#answer(connection, message.id, async () => ({
          pattern: await this.#commands.play(auth, message),
        }));
        break;
      case 'end_pattern':
        void this.#answer(connection, message.id, async () => {
          await this.#commands.endPattern(auth, message);
          return {};
        });
        break;
      case 'stop':
        void this.#answer(connection, message.id, async () => ({ safety: await this.#generalStop.stop(auth) }));
        break;
      case 'release':
        void this.#answer(connection, message.id, async () => ({ safety: this.#generalStop.release(auth) }));
        break;
      case 'audio_on':
        void this.#answer(connection, message.id, async () => ({ audio: this.#listen(connection, auth, message) }));
        break;
      case 'audio_off':
        this.#stopListening(connection);
        this.#succeed(connection, message.id);
        break;
      case 'audio_report':
        connection.listener?.report(message.stream, message.state, message.reason ?? 'failed');
        this.#succeed(connection, message.id);
        break;
      case 'ping':
        this.#succeed(connection, message.id);
        break;
    }
  }

  #listen(connection: Connection, auth: Auth, { client, name, ready }: ClientMessage & { type: 'audio_on' }): { client: string; name: string } {
    if (connection.listener?.client === client) {
      connection.listener.setReady(ready);
      return { client, name: this.#audioClients.get(client).name };
    }
    this.#stopListening(connection);
    const entered = this.#audioClients.enter(auth, { client, name, isReady: ready }, (sent) => {
      // Forgotten by someone: it may come back as another one.
      if (sent.type === 'audio_off') connection.listener = undefined;
      this.#send(connection, sent);
    });
    connection.listener = entered;
    return { client, name: entered.name };
  }

  #stopListening(connection: Connection): void {
    connection.listener?.leave();
    connection.listener = undefined;
  }

  #authenticate(connection: Connection, message: ClientMessage & { type: 'auth' }): void {
    if (connection.auth) {
      this.#fail(connection, message.id, 'already_authenticated', 'This connection is already authenticated');
      return;
    }
    try {
      const auth = this.#accounts.authenticateToken(message.token);
      if (!auth) throw new ApiError(401, 'invalid_token', 'Unknown or revoked access token');
      requireTokenKind(auth, 'api');
      connection.auth = auth;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      this.#sendError(connection, message.id, error.toJSON());
      this.#reject(connection);
      return;
    }
    clearTimeout(connection.authTimer);
    this.#succeed(connection, message.id);
    this.#send(connection, { type: 'server', version: VERSION });
  }

  #subscribe(connection: Connection, auth: Auth, topic: string, id: MessageId | undefined): void {
    const permission = this.#permissionFor(topic);
    if (!permission) {
      this.#fail(connection, id, 'unknown_topic', 'No such topic');
      return;
    }
    if (!auth.permissions.has(permission)) {
      this.#fail(connection, id, 'forbidden', `Needs the permission ${permission}`);
      return;
    }
    if (connection.subscriptions.has(topic)) {
      this.#fail(connection, id, 'already_subscribed', 'Already subscribed to this topic');
      return;
    }
    if (connection.subscriptions.size >= MAX_SUBSCRIPTIONS) {
      this.#fail(connection, id, 'too_many_subscriptions', `At most ${MAX_SUBSCRIPTIONS} topics per connection`);
      return;
    }

    let subscription;
    try {
      const definition = this.#personalTopics.get(topic);
      if (definition) {
        const report = (error: unknown) => this.#log.error({ err: error, topic }, 'live topic failed');
        connection.personal.set(topic, new PersonalTopic(definition, auth, report));
      }
      subscription = (connection.personal.get(topic)?.store ?? this.#state).subscribe(
        topic,
        (patch) => this.#sendText(connection, patch.encoded),
        () => {
          connection.subscriptions.delete(topic);
          this.#send(connection, { type: 'closed', topic });
        },
      );
    } catch (error) {
      this.#log.error({ err: error, topic }, 'topic failed to start');
      this.#fail(connection, id, 'topic_failed', 'This topic could not be started');
      return;
    }
    connection.subscriptions.set(topic, subscription.unsubscribe);
    this.#succeed(connection, id);
    this.#send(connection, { type: 'snapshot', topic, state: subscription.state });
  }

  /** Drops dead connections (so that their producers stop) and those whose session has ended. */
  #checkConnections(): void {
    for (const connection of [...this.#connections]) {
      if (!connection.isAlive) {
        connection.socket.terminate();
        this.#release(connection);
      } else if (connection.auth && !this.#accounts.tryRenew(connection.auth)) {
        this.#reject(connection);
      } else {
        connection.isAlive = false;
        connection.socket.ping();
      }
    }
  }

  #permissionFor(topic: string): Permission | undefined {
    return this.#personalTopics.get(topic)?.permission ?? this.#state.permissionFor(topic);
  }

  /** Brings a connection in line with what its caller may do now, tells them, or ends it when nothing is left. */
  #renewAccess(connection: Connection): void {
    const before = connection.auth;
    if (!before) return;
    const auth = this.#accounts.tryRenew(before);
    if (!auth) {
      this.#reject(connection);
      return;
    }
    connection.auth = auth;
    for (const [topic, unsubscribe] of [...connection.subscriptions]) {
      const permission = this.#permissionFor(topic);
      if (!permission || auth.permissions.has(permission)) continue;
      unsubscribe();
      connection.subscriptions.delete(topic);
      connection.personal.delete(topic);
      this.#send(connection, { type: 'closed', topic });
    }
    const identity = toIdentity(auth);
    if (JSON.stringify(identity) !== JSON.stringify(toIdentity(before))) {
      this.#send(connection, { type: 'identity', identity });
    }
    for (const topic of connection.personal.values()) topic.update(auth);
  }

  #reject(connection: Connection): void {
    this.#release(connection);
    connection.socket.close(CLOSE_UNAUTHENTICATED, 'authentication required');
  }

  /** Forgets the connection at once, without waiting for the closing handshake. */
  #release(connection: Connection): void {
    if (!this.#connections.delete(connection)) return;
    clearTimeout(connection.authTimer);
    for (const unsubscribe of connection.subscriptions.values()) unsubscribe();
    connection.subscriptions.clear();
    connection.personal.clear();
    this.#stopListening(connection);
    if (this.#connections.size === 0) {
      clearInterval(this.#heartbeat);
      this.#heartbeat = undefined;
    }
  }

  /** Runs something that takes time, and answers when it is done. */
  async #answer(
    connection: Connection,
    id: MessageId | undefined,
    work: () => Promise<Pick<ServerMessage & { type: 'result'; ok: true }, 'command' | 'pattern' | 'safety' | 'audio'>>,
  ): Promise<void> {
    try {
      this.#succeed(connection, id, await work());
    } catch (error) {
      if (error instanceof ApiError) {
        this.#sendError(connection, id, error.toJSON());
        return;
      }
      this.#log.error({ err: error }, 'WebSocket message failed');
      this.#fail(connection, id, 'internal_error', 'Internal error');
    }
  }

  #succeed(connection: Connection, id: MessageId | undefined, details: object = {}): void {
    this.#send(connection, { ...(id !== undefined && { id }), type: 'result', ok: true, ...details });
  }

  #fail(connection: Connection, id: MessageId | undefined, code: string, message: string): void {
    this.#sendError(connection, id, { code, message });
  }

  #sendError(
    connection: Connection,
    id: MessageId | undefined,
    error: (ServerMessage & { type: 'result'; ok: false })['error'],
  ): void {
    this.#send(connection, { ...(id !== undefined && { id }), type: 'result', ok: false, error });
  }

  #send(connection: Connection, message: ServerMessage): void {
    this.#sendText(connection, JSON.stringify(message));
  }

  #sendText({ socket }: Connection, text: string): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.#log.warn('dropping a WebSocket client that is too slow');
      socket.terminate();
      return;
    }
    socket.send(text);
  }
}
