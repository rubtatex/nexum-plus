import type {
  BluetoothConnection,
  BluetoothDevice,
  SerialConnection,
  SerialPortInfo,
  SerialSettings,
} from '@nexumplus/sdk';
import type { MdnsSocket } from '../discovery/mdns-scanner.ts';

/**
 * What the server reaches devices with. Each part loads its library the first time it is used, throws
 * `TransportError`, and can be replaced: `@nexumplus/sdk/testing` has some that only exist in memory.
 */
export interface Hardware {
  serial?: SerialHardware;
  bluetooth?: BluetoothHardware;
  /** Opens a multicast DNS socket. */
  mdns?: () => Promise<MdnsSocket>;
}

export interface SerialHardware {
  list(): Promise<Omit<SerialPortInfo, 'isFree'>[]>;
  open(path: string, settings: SerialSettings): Promise<SerialConnection>;
}

/** One adapter. Never asked to connect while it scans, nor to do two things at once. */
export interface BluetoothHardware {
  /** Resolves once it can be used. `onFailure` is called if it no longer can, with every link lost. */
  start(onFailure: (error: Error) => void): Promise<void>;
  stop(): Promise<void>;
  /** Reports a device each time it is seen, with everything known of it. */
  startScan(onSeen: (device: BluetoothDevice) => void): Promise<void>;
  stopScan(): Promise<void>;
  /** Only for a device seen since the start. */
  connect(id: string): Promise<BluetoothConnection>;
}
