import type { JsonObject } from '@nexumplus/sdk';
import type { Generation } from './generations.ts';

export interface CoyoteEntry {
  /** Its Bluetooth address, or what stands for it. */
  id: string;
  generation: Generation;
}

export function parseEntry({ id, generation }: JsonObject): CoyoteEntry {
  if (typeof id !== 'string' || (generation !== 2 && generation !== 3)) throw new Error('Not the data of a Coyote');
  return { id, generation };
}
