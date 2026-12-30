import { toUuid, TransportError, type BluetoothCharacteristic, type BluetoothConnection } from '@nexumplus/sdk';
import { CoyoteV2, V2 } from './coyote-v2.ts';
import { CoyoteV3, V3 } from './coyote-v3.ts';
import type { CoyoteLink } from './link.ts';

export type Generation = 2 | 3;

export const modelOf = (generation: Generation) => `Coyote ${generation}.0`;

/** From what it offers once connected, which no name can fake by accident. */
export function recognise(characteristics: readonly BluetoothCharacteristic[]): Generation | undefined {
  const has = (service: string, uuid: string) =>
    characteristics.some((found) => found.service === toUuid(service) && found.uuid === toUuid(uuid));
  if (has(V3.service, V3.write) && has(V3.service, V3.notify)) return 3;
  if (has(V2.service, V2.strength) && has(V2.service, V2.pulses.a) && has(V2.service, V2.pulses.b)) return 2;
  return undefined;
}

/** From what it announces, before connecting. */
export function guess(name: string): Generation {
  return name.toUpperCase().startsWith('47L121') ? 3 : 2;
}

export function toLink(connection: BluetoothConnection, generation: Generation): CoyoteLink {
  if (recognise(connection.characteristics) !== generation) {
    throw new TransportError('not_supported', `This is not a ${modelOf(generation)}`);
  }
  return generation === 3 ? new CoyoteV3(connection) : new CoyoteV2(connection);
}

const FIRMWARE = toUuid('2a26');

/** Where Bluetooth devices usually have it. */
export async function readFirmware(connection: BluetoothConnection): Promise<string | undefined> {
  const found = connection.characteristics.find(({ uuid, canRead }) => uuid === FIRMWARE && canRead);
  if (!found) return undefined;
  const text = Buffer.from(await connection.read(found.service, found.uuid)).toString('utf8');
  return text.replaceAll('\0', '').trim() || undefined;
}
