import type { JsonObject, SerialPortReference } from '@nexumplus/sdk';

export interface Et312Entry {
  port: SerialPortReference;
  /** The last one agreed with the box, which keeps it until it is turned off. 0 for none. */
  key: number;
}

export function parseEntry({ port, key = 0 }: JsonObject): Et312Entry {
  if (typeof port !== 'object' || port === null || Array.isArray(port) || typeof port.path !== 'string') {
    throw new Error('Not the data of an ET-312');
  }
  if (typeof key !== 'number' || !Number.isInteger(key) || key < 0 || key > 0xff) throw new Error('Not a key');
  const { path, vendorId, productId, serialNumber } = port;
  return {
    port: {
      path,
      ...(typeof vendorId === 'string' && { vendorId }),
      ...(typeof productId === 'string' && { productId }),
      ...(typeof serialNumber === 'string' && { serialNumber }),
    },
    key,
  };
}

export const toData = ({ port, key }: Et312Entry): JsonObject => ({ port: { ...port }, key });
