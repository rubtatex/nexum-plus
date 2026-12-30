import type { JsonObject } from '@nexumplus/sdk';
import type { KnownToy } from './identity.ts';

export const DEFAULT_ADDRESS = 'ws://127.0.0.1:12345';
const DEFAULT_PORT = '12345';

export interface ButtplugEntry {
  address: string;
  /** Someone asked for a search when adding the server, and it has not been done yet. */
  search: boolean;
  /** Toys seen so far, to recognise them later. */
  toys: KnownToy[];
}

export function parseEntry({ address, search, toys }: JsonObject): ButtplugEntry {
  if (typeof address !== 'string' || parseAddress(address) !== address || !Array.isArray(toys)) {
    throw new Error('Not the data of a Buttplug server');
  }
  return { address, search: search === true, toys: toys.map(parseKnownToy) };
}

function parseKnownToy(value: unknown): KnownToy {
  const { name, number, index, label } = (value ?? {}) as Record<string, unknown>;
  if (typeof name !== 'string' || typeof number !== 'number' || typeof index !== 'number') {
    throw new Error('Not a toy');
  }
  return { name, number, index, label: typeof label === 'string' ? label : null };
}

/** Accepts `pc.local`, `192.168.1.20:12345` or a complete address. Undefined when it is none of them. */
export function parseAddress(text: string): string | undefined {
  const trimmed = text.trim();
  const complete = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `ws://${trimmed}`;
  if (!URL.canParse(complete)) return undefined;
  const url = new URL(complete);
  if ((url.protocol !== 'ws:' && url.protocol !== 'wss:') || url.hostname === '' || url.username || url.password) {
    return undefined;
  }
  // The usual port of the scheme is dropped by `URL`, even when it was written.
  const isPortWritten = /^[a-z]+:\/\/[^/?#]*:\d+(?:[/?#]|$)/i.test(complete);
  if (url.protocol === 'ws:' && url.port === '' && !isPortWritten) url.port = DEFAULT_PORT;
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  const port = url.port || (url.protocol === 'wss:' ? '443' : '80');
  const path = url.pathname === '/' ? '' : url.pathname;
  return `${url.protocol}//${url.hostname}:${port}${path}`;
}
