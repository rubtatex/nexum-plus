import type { JsonObject, SerialPortReference } from '@nexumplus/sdk';
import { describeComponent, type Announcement } from './description.ts';

export interface ComponentEntry {
  port: SerialPortReference;
  announcement: Announcement;
}

export function parseEntry({ port, introduction, attributes }: JsonObject): ComponentEntry {
  if (typeof port !== 'object' || port === null || Array.isArray(port) || typeof port.path !== 'string') {
    throw new Error('Not the data of a component');
  }
  if (typeof introduction !== 'string' || typeof attributes !== 'string') {
    throw new Error('Not the data of a component');
  }
  const announcement = { introduction, attributes };
  describeComponent(announcement);
  const { path, vendorId, productId, serialNumber } = port;
  return {
    port: {
      path,
      ...(typeof vendorId === 'string' && { vendorId }),
      ...(typeof productId === 'string' && { productId }),
      ...(typeof serialNumber === 'string' && { serialNumber }),
    },
    announcement,
  };
}

export const toData = ({ port, announcement }: ComponentEntry): JsonObject => ({ port: { ...port }, ...announcement });
