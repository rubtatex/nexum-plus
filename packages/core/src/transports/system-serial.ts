import type { EventEmitter } from 'node:events';
import { TransportError, type SerialConnection, type SerialPortInfo } from '@nexumplus/sdk';
import type { SerialHardware } from './hardware.ts';

/** The ports of this machine. */
export const systemSerial: SerialHardware = {
  list: async () => {
    const { SerialPort } = await import('serialport');
    try {
      return (await SerialPort.list()).map(toPortInfo);
    } catch (error) {
      throw toTransportError(error);
    }
  },
  open: async (path, { hardwareFlowControl = false, ...settings }): Promise<SerialConnection> => {
    const { SerialPort } = await import('serialport');
    const port = new SerialPort({ path, ...settings, rtscts: hardwareFlowControl, autoOpen: false });
    // Without a listener, an error would stop the server. The port closes by itself when it is lost.
    port.on('error', () => {});
    await new Promise<void>((resolve, reject) => {
      port.open((error) => (error ? reject(toTransportError(error)) : resolve()));
    });
    wakeOnReadiness(port);
    const closed = new Promise<Error | undefined>((resolve) => {
      port.once('close', (error: Error | null | undefined) =>
        resolve(error ? new TransportError('closed', `${path} disappeared`, { cause: error }) : undefined),
      );
    });

    let signals = { dtr: true, rts: true };
    return {
      path,
      closed,
      close: async () => {
        if (port.isOpen) port.close(() => {});
        await closed;
      },
      write: (data) =>
        new Promise((resolve, reject) => {
          if (!port.isOpen) {
            reject(new TransportError('closed', 'The port is closed'));
            return;
          }
          port.write(typeof data === 'string' ? Buffer.from(data, 'latin1') : Buffer.from(data), (error) =>
            error ? reject(toTransportError(error)) : resolve(),
          );
        }),
      onData: (listener) => {
        port.on('data', listener);
        return () => port.off('data', listener);
      },
      setSignals: (changes) =>
        new Promise((resolve, reject) => {
          signals = { ...signals, ...changes };
          port.set(signals, (error) => (error ? reject(toTransportError(error)) : resolve()));
        }),
    };
  },
};

/**
 * On Linux, the library learns that bytes are there by a call Node does not know of, after which Node
 * does not run what waits on a promise: the bytes stayed unread until the next timer or request, for
 * seconds on a quiet server, and a box that had answered at once was taken for silent. An immediate is
 * run by Node itself, and what waits runs with it.
 */
export function wakeOnReadiness(port: object): void {
  const { poller } = (port as { port?: { poller?: Pick<EventEmitter, 'on'> } }).port ?? {};
  if (!poller) return;
  const wake = (): void => void setImmediate(() => {});
  for (const event of ['readable', 'writable', 'disconnect']) poller.on(event, wake);
}

interface ListedPort {
  path: string;
  manufacturer?: string | undefined;
  serialNumber?: string | undefined;
  vendorId?: string | undefined;
  productId?: string | undefined;
}

export function toPortInfo(port: ListedPort): Omit<SerialPortInfo, 'isFree'> {
  const { path, manufacturer, serialNumber, vendorId, productId } = port;
  // The system also names a manufacturer for ports that are not on USB, which says nothing.
  if (!vendorId || !productId) return { path };
  return {
    path,
    vendorId: vendorId.toLowerCase().padStart(4, '0'),
    productId: productId.toLowerCase().padStart(4, '0'),
    ...(serialNumber && { serialNumber }),
    ...(manufacturer && { manufacturer }),
  };
}

/** The library only gives the message of the system. */
export function toTransportError(error: unknown, platform: string = process.platform): TransportError {
  const message = error instanceof Error ? error.message : String(error);
  const options = { cause: error };
  if (/no such|not found|cannot find/i.test(message)) return new TransportError('port_not_found', message, options);
  if (/lock|busy|temporarily unavailable/i.test(message)) return new TransportError('port_in_use', message, options);
  if (/denied|not permitted/i.test(message)) {
    // Windows says this of a port another program holds, and gives no other reason to refuse one.
    return new TransportError(platform === 'win32' ? 'port_in_use' : 'access_denied', message, options);
  }
  return new TransportError('failed', message, options);
}
