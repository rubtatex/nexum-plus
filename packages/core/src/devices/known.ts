import type { Storage } from '../storage/storage.ts';
import { parseDescriptor, type CompleteDescriptor } from './descriptor.ts';
import type { DeviceRegistry } from './registry.ts';

export interface KnownDevice {
  integrationId: string;
  descriptor: Pick<CompleteDescriptor, 'attributes' | 'capabilities' | 'cards'>;
}

/** What is known of a device, even one that is hidden because its integration is disabled. Undefined once removed. */
export function findKnownDevice(devices: DeviceRegistry, storage: Storage, id: string): KnownDevice | undefined {
  const device = devices.find(id);
  if (device) return device;
  const record = storage.devices.get(id);
  if (!record) return undefined;
  const { integrationId } = record;
  try {
    return { integrationId, descriptor: parseDescriptor(record.descriptor) };
  } catch {
    // Written by a version that described devices differently.
    return { integrationId, descriptor: { attributes: [], capabilities: [], cards: [] } };
  }
}
