import {
  TransportError,
  type BluetoothTransport,
  type IntegrationManifest,
  type Link,
  type SerialTransport,
  type Transport,
  type Transports,
} from '@nexumplus/sdk';
import { BluetoothHub, type BluetoothHubOptions } from './bluetooth-hub.ts';
import type { Hardware } from './hardware.ts';
import { SerialHub } from './serial-hub.ts';

/** What one entry or one flow holds. */
export interface TransportScope extends Transports {
  /** Closes everything it still holds. Nothing can be opened with it any more. */
  release(): Promise<void>;
}

/** The only way integrations reach hardware. */
export class TransportHub {
  readonly serial: SerialHub;
  readonly bluetooth: BluetoothHub;

  constructor(hardware: Hardware, options: { bluetooth?: BluetoothHubOptions } = {}) {
    this.serial = new SerialHub(hardware.serial);
    this.bluetooth = new BluetoothHub(hardware.bluetooth, options.bluetooth);
  }

  /** Lets go of the adapter at once. Entries and flows must have been closed. */
  close(): Promise<void> {
    return this.bluetooth.close();
  }

  /** `owner` is shown to whoever wants something it holds. What is under way ends when `signal` is aborted. */
  createScope(owner: string, { id, transports = [] }: IntegrationManifest, signal: AbortSignal): TransportScope {
    const links = new Set<Link>();
    let isReleased = false;
    const hold = async <T extends Link>(open: () => Promise<T>): Promise<T> => {
      if (isReleased) throw new TransportError('closed', 'This entry is no longer active');
      const link = await open();
      if (isReleased) {
        await link.close();
        throw new TransportError('closed', 'This entry is no longer active');
      }
      links.add(link);
      void link.closed.then(() => links.delete(link));
      return link;
    };
    const requireDeclared = (transport: Transport) => {
      if (transports.includes(transport)) return;
      throw new Error(`The manifest of "${id}" does not declare the transport "${transport}"`);
    };

    const serial: SerialTransport = {
      list: () => this.serial.list(),
      open: (port, settings) => hold(() => this.serial.open(port, settings, owner)),
    };
    const bluetooth: BluetoothTransport = {
      scan: (durationMs) => this.bluetooth.scan(durationMs, signal),
      connect: (address, options = {}) => hold(() => this.bluetooth.connect(address, options, signal)),
    };
    return {
      get serial() {
        requireDeclared('serial');
        return serial;
      },
      get bluetooth() {
        requireDeclared('bluetooth');
        return bluetooth;
      },
      release: async () => {
        isReleased = true;
        await Promise.all([...links].map((link) => link.close()));
      },
    };
  }
}
