import type { JsonObject, SerialPortReference } from '@nexumplus/sdk';
import { fromJson, toJson, type Pattern } from './patterns.ts';

export interface BoxEntry {
  port: SerialPortReference;
  /** Absent before the firmware 2.0. */
  serialNumber?: string;
  /** As last read, so that the device is described in full before it is reached. */
  patterns: Pattern[];
}

export function parseEntry({ port, serialNumber, patterns }: JsonObject): BoxEntry {
  if (typeof port !== 'object' || port === null || Array.isArray(port) || typeof port.path !== 'string') {
    throw new Error('Not the data of a ZC95');
  }
  const { path, vendorId, productId, serialNumber: cableNumber } = port;
  return {
    port: {
      path,
      ...(typeof vendorId === 'string' && { vendorId }),
      ...(typeof productId === 'string' && { productId }),
      ...(typeof cableNumber === 'string' && { serialNumber: cableNumber }),
    },
    ...(typeof serialNumber === 'string' && { serialNumber }),
    patterns: fromJson(patterns),
  };
}

export function toEntryData({ port, serialNumber, patterns }: BoxEntry): JsonObject {
  return {
    port: { ...port },
    ...(serialNumber !== undefined && { serialNumber }),
    patterns: toJson(patterns),
  };
}
