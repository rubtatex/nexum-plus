import type { CapabilityValue, FormValues } from '@nexumplus/sdk';
import { pino } from 'pino';
export { FakeAudioSystem, FakeProcess } from './audio/fake-system.ts';
import { UNRESTRICTED } from './access/restrictions.ts';
import type { UserRecord } from './storage/storage.ts';
import type { AcceptedCommand } from './devices/commands.ts';
import type { Pattern } from './devices/pattern.ts';
import { deviceTopic } from './devices/registry.ts';
import type { FlowView } from './integrations/flows.ts';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type ServerOptions } from './server.ts';
import type { TopicState } from './state/topic-state.ts';
import { openSqliteStorage } from './storage/sqlite.ts';

export type TestCoreOptions = Pick<ServerOptions, 'integrationsPath' | 'hardware' | 'audio' | 'scanners' | 'timeouts'>;

/**
 * The real server, with an empty database in memory and the hardware the test gives, for tests of
 * integrations: what it checks, limits and stops is what users will get. Call `close` at the end.
 */
export async function startTestCore(options: TestCoreOptions) {
  const storage = openSqliteStorage(':memory:');
  const server = await createServer({
    storage,
    log: pino({ level: 'silent' }),
    interfacePath: 'does-not-exist',
    store: { path: join(tmpdir(), `nexum-none-${randomUUID()}`) },
    ...options,
  });
  // Someone who may do everything.
  const user: UserRecord = {
    id: 'tester',
    username: 'tester',
    displayName: 'Tester',
    roleId: 'admin',
    passwordHash: '',
    disabled: false,
    createdAt: 0,
    restrictions: UNRESTRICTED,
    expiresAt: null,
  };
  storage.users.insert(user);
  const { auth: tester } = server.accounts.openSession(user);
  const { commands, devices, discovery, flows, generalStop, integrations, state } = server;
  const accepted: AcceptedCommand[] = [];
  commands.onAccepted((command) => accepted.push(command));

  return {
    server,
    /** Every command accepted so far. */
    accepted,

    /** Enables an integration and goes through its flow with these answers, or stops at the first refusal. */
    configure: async (integration: string, answers: FormValues[] = [], discovered?: string): Promise<FlowView> => {
      const { error } = await integrations.setEnabled(integration, true);
      if (error) throw new Error(error);
      let view = await flows.start(integration, discovered);
      for (const values of answers) {
        if (view.type !== 'form' || view.errors.length > 0) break;
        view = await flows.submit(view.id, view.step, values);
      }
      return view;
    },

    send: (device: string, capability: string, value?: CapabilityValue, durationMs?: number) =>
      commands.execute(tester, { device, capability, value, durationMs }),

    play: (device: string, capability: string, pattern: Pattern) =>
      commands.play(tester, { device, capability, pattern }),

    endPattern: (device: string, capability: string) => commands.endPattern(tester, { device, capability }),

    stop: () => generalStop.stop(tester),
    release: () => generalStop.release(tester),

    /** Live values of a device: `available`, `capability.<key>`, `attribute.<key>`… */
    state: (device: string): TopicState => state.read(deviceTopic(device)) ?? {},

    /** Starts what a device only does while someone looks at it. Returns how to end. */
    watch: (device: string): (() => void) => state.subscribe(deviceTopic(device), () => {}).unsubscribe,

    /** What scanners find in that time that the integration claims. */
    discover: (integration: string, durationMs = 20) =>
      discovery.scanFor(integration, durationMs, new AbortController().signal),

    deviceIds: () => devices.list().map(({ id }) => id),

    close: async () => {
      await server.app.close();
      storage.close();
    },
  };
}

export type TestCore = Awaited<ReturnType<typeof startTestCore>>;
