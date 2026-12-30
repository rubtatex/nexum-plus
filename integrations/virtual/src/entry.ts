import type { JsonObject } from '@nexumplus/sdk';

export interface VirtualEntry {
  name: string;
  channels: number;
  lock: boolean;
}

export function parseEntry({ name, channels, lock }: JsonObject): VirtualEntry {
  if (typeof name !== 'string' || typeof channels !== 'number' || typeof lock !== 'boolean') {
    throw new Error('Not the data of a virtual device');
  }
  return { name, channels, lock };
}
