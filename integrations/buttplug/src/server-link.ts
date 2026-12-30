import { TransportError, type Delivery, type DeviceHandle, type EntryContext, type JsonObject } from '@nexumplus/sdk';
import { connect, type ButtplugClient } from './client.ts';
import { describeServer, describeToy } from './descriptors.ts';
import type { ButtplugEntry } from './entry.ts';
import { recognise, type KnownToy } from './identity.ts';
import { ToyDevice } from './toy-device.ts';
import type { Toy } from './toy.ts';

/** A teardown has a second, and the server stops everything anyway once its client is gone. */
const LAST_STOP_TIMEOUT_MS = 600;
const FIRST_SEARCH_MS = 30_000;

type Context = Pick<EntryContext<ButtplugEntry>, 'data' | 'log' | 'addDevice' | 'saveData'>;

/** One Intiface, and the toys it has or had. */
export class ServerLink {
  readonly #context: Context;
  readonly #server: DeviceHandle;
  readonly #known: KnownToy[];
  readonly #devices = new Map<KnownToy, ToyDevice>();
  /** Since the last connection. */
  readonly #seen = new Set<KnownToy>();
  #client: ButtplugClient | undefined;
  #mustSearch: boolean;
  #searchTimer: NodeJS.Timeout | undefined;

  constructor(context: Context) {
    this.#context = context;
    this.#known = context.data.toys;
    this.#mustSearch = context.data.search;
    this.#server = context.addDevice(describeServer(context.data.address), {
      send: ({ durationMs = FIRST_SEARCH_MS }) => this.#search(durationMs),
    });
  }

  async connect(signal: AbortSignal): Promise<ButtplugClient> {
    const { address } = this.#context.data;
    const client = await connect(address, signal);
    client.events = {
      onToys: (toys) => this.#update(client, toys),
      onReading: (reading) => this.#deviceAt(reading.toy)?.receive(reading),
      onScanningFinished: () => this.#endSearch(),
    };
    this.#client = client;
    this.#server.setAvailable({ attributes: { searching: false, toys: 0 } });
    void client.closed.then(() => this.#lose());
    try {
      await client.refresh();
      if (this.#mustSearch) {
        this.#mustSearch = false;
        this.#save();
        await this.#search(FIRST_SEARCH_MS);
      }
    } catch (error) {
      client.close();
      throw error;
    }
    return client;
  }

  async close(): Promise<void> {
    const client = this.#client;
    if (!client) return;
    await client.request(client.dialect.stopAll(), LAST_STOP_TIMEOUT_MS).catch((error: unknown) => {
      this.#context.log.warn({ err: error }, 'toys may not be stopped');
    });
    client.close();
  }

  #update(client: ButtplugClient, toys: Toy[]): void {
    const isSame = (one: Toy, other: Toy | undefined) => one.index === other?.index && one.name === other.name;
    for (const device of this.#devices.values()) {
      if (device.toy && !toys.some((toy) => isSame(toy, device.toy))) device.disappear();
    }
    const present = [...this.#devices].filter(([, device]) => device.toy);
    const identified = new Map<Toy, KnownToy>();
    for (const toy of toys) {
      const known = present.find(([, device]) => isSame(toy, device.toy))?.[0];
      if (known) identified.set(toy, known);
    }
    const arrived = recognise(
      toys.filter((toy) => !identified.has(toy)),
      this.#known,
      { isPresent: (toy) => this.#devices.get(toy)?.toy !== undefined, wasSeen: (toy) => this.#seen.has(toy) },
    );
    for (const [toy, known] of [...identified, ...arrived]) this.#welcome(client, toy, known);
    this.#server.report({ attributes: { toys: toys.length } });
  }

  #welcome(client: ButtplugClient, toy: Toy, known: KnownToy): void {
    const { data, log, addDevice } = this.#context;
    this.#seen.add(known);
    const isNew = !this.#known.includes(known);
    if (isNew) this.#known.push(known);
    if (isNew || known.index !== toy.index || (toy.label !== undefined && known.label !== toy.label)) {
      known.index = toy.index;
      known.label = toy.label ?? known.label;
      this.#save();
    }
    try {
      const described = describeToy(data.address, toy, known);
      const presence = { client, toy, described };
      const device = this.#devices.get(known);
      if (!device?.toy && described.unknown.length > 0) {
        log.warn({ toy: toy.name, types: described.unknown }, 'outputs of an unknown type are left out');
      }
      if (device) device.appear(presence);
      else this.#devices.set(known, new ToyDevice(presence, addDevice));
    } catch (error) {
      // The others must still work.
      log.error({ err: error, toy: toy.name }, 'toy not added');
    }
  }

  async #search(durationMs: number): Promise<Delivery> {
    const client = this.#client;
    if (!client) throw new TransportError('closed', 'Not connected to Intiface');
    clearTimeout(this.#searchTimer);
    await client.request(['StartScanning', {}]);
    this.#server.report({ attributes: { searching: true } });
    clearTimeout(this.#searchTimer);
    this.#searchTimer = setTimeout(() => {
      this.#endSearch();
      client.request(['StopScanning', {}]).catch((error: unknown) => {
        this.#context.log.warn({ err: error }, 'the search may still be going on');
      });
    }, durationMs);
    return 'confirmed';
  }

  #endSearch(): void {
    this.#server.report({ attributes: { searching: false } });
  }

  #lose(): void {
    this.#client = undefined;
    clearTimeout(this.#searchTimer);
    this.#seen.clear();
    for (const device of this.#devices.values()) if (device.toy) device.disappear();
    this.#server.setUnavailable();
  }

  #deviceAt(index: number): ToyDevice | undefined {
    return [...this.#devices.values()].find(({ toy }) => toy?.index === index);
  }

  #save(): void {
    const { address } = this.#context.data;
    const data: JsonObject = { address, search: this.#mustSearch, toys: this.#known.map((toy) => ({ ...toy })) };
    this.#context.saveData(data);
  }
}
