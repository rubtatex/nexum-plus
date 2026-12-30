import { networkInterfaces } from 'node:os';
import type { Scanner } from './scanner.ts';

/** When to ask again: some answers get lost, and what starts later may not announce itself. */
const FIRST_DELAYS_MS = [1_000, 3_000];
const INTERVAL_MS = 15_000;
/** Anything on the network can answer. */
const MAX_INSTANCES = 200;

/** The part of `multicast-dns` that is used. */
export interface MdnsSocket {
  on(event: 'response', listener: (packet: MdnsResponse) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  query(questions: { name: string; type: 'PTR' | 'SRV' | 'TXT' }[]): void;
  destroy(): void;
}

export interface MdnsRecord {
  name: string;
  type: string;
  ttl?: number;
  data?: unknown;
}

export interface MdnsResponse {
  answers: MdnsRecord[];
  additionals: MdnsRecord[];
}

interface Instance {
  readonly name: string;
  readonly type: string;
  target: { host: string; port: number } | undefined;
  txt: string[];
}

export async function openMdns(): Promise<MdnsSocket> {
  const { default: open } = await import('multicast-dns');
  const addresses = Object.values(networkInterfaces()).flatMap((all = []) => {
    const address = all.find(({ family, internal }) => family === 'IPv4' && !internal);
    return address ? [address.address] : [];
  });
  if (addresses.length === 0) throw new Error('No network');
  // Bound to an address, a socket hears nothing sent to the group on Linux.
  return joinSockets(addresses.map((address) => open({ interface: address, bind: '0.0.0.0' })));
}

/**
 * One socket for all the networks of the machine: left alone, the library only asks on the first one, which
 * may be a VPN. A network that fails counts only when no other is left.
 */
export function joinSockets(sockets: MdnsSocket[]): MdnsSocket {
  const usable = new Set(sockets);
  const errorListeners: ((error: Error) => void)[] = [];
  for (const socket of sockets) {
    socket.on('error', (error) => {
      if (!usable.delete(socket)) return;
      socket.destroy();
      if (usable.size === 0) for (const listener of errorListeners) listener(error);
    });
  }
  return {
    on: (event: 'response' | 'error', listener: ((packet: MdnsResponse) => void) | ((error: Error) => void)) => {
      if (event === 'error') errorListeners.push(listener as (error: Error) => void);
      else for (const socket of sockets) socket.on('response', listener as (packet: MdnsResponse) => void);
    },
    query: (questions) => {
      for (const socket of usable) socket.query(questions);
    },
    destroy: () => {
      for (const socket of usable) socket.destroy();
      usable.clear();
    },
  };
}

/** Services on the local network, of the types that manifests ask for. Without any, nothing is opened. */
export function createMdnsScanner(open: () => Promise<MdnsSocket>, listTypes: () => string[]): Scanner {
  return {
    source: 'mdns',
    start: async (report) => {
      const types = [...new Set(listTypes().map((type) => type.toLowerCase()))];
      if (types.length === 0) return () => {};

      const socket = await open();
      const instances = new Map<string, Instance>();
      const addresses = new Map<string, Set<string>>();

      const publish = (key: string, { name, type, target, txt }: Instance) => {
        if (!target) return;
        const { host, port } = target;
        report.found({
          key,
          name,
          properties: { type, name, host, port, txt, addresses: [...(addresses.get(host.toLowerCase()) ?? [])] },
        });
      };

      socket.on('error', report.failed);
      socket.on('response', ({ answers, additionals }) => {
        const records = [...answers, ...additionals];
        const changed = new Set<string>();
        // In this order, since each kind refers to what the previous ones give.
        for (const { type, name, data, ttl } of records) {
          const serviceType = types.find((candidate) => name.toLowerCase() === `${candidate}.local`);
          if (type !== 'PTR' || !serviceType || typeof data !== 'string') continue;
          const key = data.toLowerCase();
          if (ttl === 0) {
            if (instances.delete(key)) report.lost(key);
          } else if (!instances.has(key) && instances.size < MAX_INSTANCES) {
            const label = key.endsWith(`.${serviceType}.local`) ? data.slice(0, -serviceType.length - 7) : data;
            instances.set(key, { name: label, type: serviceType, target: undefined, txt: [] });
            changed.add(key);
          }
        }
        for (const { type, name, data } of records) {
          const key = name.toLowerCase();
          const instance = instances.get(key);
          if (instance && type === 'SRV' && isTarget(data)) {
            instance.target = { host: data.target, port: data.port };
            changed.add(key);
          } else if (instance && type === 'TXT') {
            instance.txt = toTexts(data);
            changed.add(key);
          }
        }
        for (const { type, name, data } of records) {
          if ((type !== 'A' && type !== 'AAAA') || typeof data !== 'string') continue;
          const host = name.toLowerCase();
          const users = [...instances].filter(([, { target }]) => target?.host.toLowerCase() === host);
          if (users.length === 0) continue;
          addresses.set(host, (addresses.get(host) ?? new Set<string>()).add(data));
          for (const [key] of users) changed.add(key);
        }
        for (const key of changed) {
          const instance = instances.get(key)!;
          publish(key, instance);
          if (!instance.target) {
            socket.query([
              { name: key, type: 'SRV' },
              { name: key, type: 'TXT' },
            ]);
          }
        }
      });

      let timer: NodeJS.Timeout | undefined;
      let count = 0;
      const ask = () => {
        socket.query(types.map((type) => ({ name: `${type}.local`, type: 'PTR' })));
        timer = setTimeout(ask, FIRST_DELAYS_MS[count++] ?? INTERVAL_MS);
      };
      ask();
      return () => {
        clearTimeout(timer);
        socket.destroy();
      };
    },
  };
}

function isTarget(data: unknown): data is { target: string; port: number } {
  const { target, port } = (data ?? {}) as Record<string, unknown>;
  return typeof target === 'string' && typeof port === 'number';
}

function toTexts(data: unknown): string[] {
  return (Array.isArray(data) ? data : [data])
    .filter((text): text is Uint8Array | string => typeof text === 'string' || text instanceof Uint8Array)
    .map((text) => (typeof text === 'string' ? text : Buffer.from(text).toString('utf8')));
}
