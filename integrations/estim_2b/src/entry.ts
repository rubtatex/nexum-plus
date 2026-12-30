import type { JsonObject, SerialPortReference } from '@nexumplus/sdk';

export interface BoxEntry {
  port: SerialPortReference;
}

export function parseEntry({ port }: JsonObject): BoxEntry {
  if (typeof port !== 'object' || port === null || Array.isArray(port) || typeof port.path !== 'string') {
    throw new Error('Not the data of a 2B');
  }
  const { path, vendorId, productId, serialNumber } = port;
  return {
    port: {
      path,
      ...(typeof vendorId === 'string' && { vendorId }),
      ...(typeof productId === 'string' && { productId }),
      ...(typeof serialNumber === 'string' && { serialNumber }),
    },
  };
}
