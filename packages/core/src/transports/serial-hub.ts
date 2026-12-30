import {
  findPort,
  TransportError,
  type SerialConnection,
  type SerialPortInfo,
  type SerialPortReference,
  type SerialSettings,
} from '@nexumplus/sdk';
import type { SerialHardware } from './hardware.ts';

/** Lends serial ports to entries and flows, each to one of them at a time. */
export class SerialHub {
  readonly #hardware: SerialHardware | undefined;
  /** Who holds each port, by path. */
  readonly #owners = new Map<string, string>();

  constructor(hardware: SerialHardware | undefined) {
    this.#hardware = hardware;
  }

  async list(): Promise<SerialPortInfo[]> {
    const ports = await this.#require().list();
    return ports.map((port) => ({ ...port, isFree: !this.#owners.has(port.path) }));
  }

  async open(
    wanted: string | SerialPortReference,
    settings: SerialSettings,
    owner: string,
  ): Promise<SerialConnection> {
    const hardware = this.#require();
    // A path given as such may be one the system does not list.
    const path = typeof wanted === 'string' ? wanted : findPort(await hardware.list(), wanted)?.path;
    if (path === undefined) throw new TransportError('port_not_found', 'The port is not there');
    const holder = this.#owners.get(path);
    if (holder !== undefined) throw new TransportError('port_in_use', `${path} is used by "${holder}"`);

    this.#owners.set(path, owner);
    try {
      const connection = await hardware.open(path, settings);
      void connection.closed.then(() => this.#owners.delete(path));
      return connection;
    } catch (error) {
      this.#owners.delete(path);
      throw error;
    }
  }

  #require(): SerialHardware {
    if (!this.#hardware) throw new TransportError('failed', 'This server has no access to serial ports');
    return this.#hardware;
  }
}
