import { fileURLToPath } from 'node:url';
import type {
  Capability,
  Delivery,
  DeviceDescriptor,
  DeviceDriver,
  StopOptions,
  DeviceHandle,
  DriverCommand,
  EntryContext,
  Integration,
  PatternFrame,
} from '@nexumplus/sdk';
import type { ServerOptions } from '../src/server.ts';
import { browser, onboard, startTestServer } from './helpers.ts';

export const FIXTURES = fileURLToPath(new URL('./integrations', import.meta.url));

export const LEVEL: Capability & { kind: 'level' } = {
  key: 'level',
  name: 'Level',
  kind: 'level',
  role: 'estim_intensity',
  sensitivity: 'high',
  min: 0,
  max: 100,
  step: 1,
  safeValue: 0,
  limits: { max: 80 },
  linkLoss: 'keeps',
};

/** For a person only. */
export const REARM: Capability & { kind: 'action' } = {
  key: 'rearm',
  name: 'Re-arm',
  kind: 'action',
  role: 'other',
  sensitivity: 'critical',
  safeValue: null,
  limits: { maxActiveMs: null },
  linkLoss: 'keeps',
  isPersonOnly: true,
};
/** The same with a value. */
export const DOSE: Capability & { kind: 'level' } = { ...LEVEL, key: 'dose', name: 'Dose', safeValue: null, isPersonOnly: true };

export const DESCRIPTOR: DeviceDescriptor = {
  key: 'one',
  name: 'Fake box',
  minCommandIntervalMs: 0,
  attributes: [{ key: 'battery', name: 'Battery', role: 'battery', kind: 'number', unit: '%' }],
  capabilities: [
    LEVEL,
    { key: 'light', name: 'Light', kind: 'toggle', role: 'light', sensitivity: 'none', safeValue: false },
    { key: 'beep', name: 'Beep', kind: 'action', role: 'sound', sensitivity: 'none', safeValue: null },
  ],
};

/** One device whose integration does what the test wants. Replace its members at any time. */
export class FakeBox implements DeviceDriver {
  readonly descriptor: DeviceDescriptor;
  readonly sent: DriverCommand[] = [];
  handle!: DeviceHandle;
  play?: (frame: PatternFrame) => Promise<Delivery>;
  stop?: (options: StopOptions) => Promise<Delivery>;
  watch?: () => () => void;
  setCeilings?: (ceilings: Readonly<Record<string, number>>) => void | Promise<void>;
  answer: (command: DriverCommand) => Promise<Delivery> = async () => 'confirmed';

  constructor(descriptor: Partial<DeviceDescriptor> = {}) {
    this.descriptor = { ...DESCRIPTOR, ...descriptor };
  }

  send(command: DriverCommand): Promise<Delivery> {
    this.sent.push(command);
    return this.answer(command);
  }
}

export function useFake(behaviour: Partial<Integration>): void {
  (globalThis as unknown as { fake: Integration }).fake = {
    createFlow: () => ({
      start: () => ({ type: 'create', title: 'Fake', data: {} }),
      submit: () => ({ type: 'abort', reason: 'unexpected', message: 'Unexpected' }),
    }),
    parseEntry: (data) => data,
    setup: () => {},
    ...behaviour,
  };
}

/** Every setup declares these boxes. */
export function useBoxes(...boxes: FakeBox[]): void {
  useFake({
    setup: (entry: EntryContext<unknown>) => {
      for (const box of boxes) box.handle = entry.addDevice(box.descriptor, box);
    },
  });
}

/** A server whose fake integration is enabled and has one entry, and the administrator's client. */
export async function startWithBoxes(boxes: FakeBox[], options: Partial<ServerOptions> = {}) {
  useBoxes(...boxes);
  const server = await startTestServer({ integrationsPath: FIXTURES, ...options });
  const { cookie, id: userId } = await onboard(server);
  const send = browser(server, cookie);
  await send('PATCH', '/integrations/fake', { enabled: true });
  const flow = await send('POST', '/flows', { integration: 'fake' });
  return {
    server,
    send,
    cookie,
    userId,
    entry: flow.body.entry as { id: string; status: string; error: string | null; devices: string[] },
    command: (value: unknown, capability = 'level', device = 'fake_box') =>
      send('POST', `/devices/${device}/commands`, { capability, ...(value !== undefined && { value }) }),
    state: async (device = 'fake_box') => (await send('GET', `/devices/${device}/state`)).body as Record<string, unknown>,
  };
}

/** A promise that settles when told to. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}
