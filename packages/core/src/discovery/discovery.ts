import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DiscoveredItem, IntegrationManifest } from '@nexumplus/sdk';
import type { FastifyBaseLogger } from 'fastify';
import { ApiError } from '../api/errors.ts';
import type { StateStore, TopicWriter } from '../state/state-store.ts';
import type { IgnoredDiscoveryRepository } from '../storage/storage.ts';
import { claims } from './matching.ts';
import type { Scanner } from './scanner.ts';

export const DISCOVERY_TOPIC = 'discovery';
/** A busy place can hold hundreds of Bluetooth devices. */
const MAX_ITEMS = 500;

export type DiscoveryStatus = 'new' | 'configured' | 'ignored';

export interface DiscoveredThing {
  id: string;
  source: string;
  name: string;
  status: DiscoveryStatus;
  /** False for an ignored item that the last scan did not find. */
  present: boolean;
  /** Never empty for an item that is present: what nobody recognises is not shown. */
  claims: { integration: string; name: string; enabled: boolean }[];
}

/** What discovery needs to know about integrations. */
export interface KnownIntegrations {
  list(): { manifest: IntegrationManifest; enabled: boolean }[];
  /** Whether an entry already covers the item. */
  covers(itemId: string): boolean;
}

export interface DiscoveryOptions {
  scanners: readonly Scanner[];
  integrations: KnownIntegrations;
  ignored: IgnoredDiscoveryRepository;
  state: StateStore;
  log: FastifyBaseLogger;
}

/** Readable origin, and nothing that reveals an address. */
export function toItemId({ source, key }: Pick<DiscoveredItem, 'source' | 'key'>): string {
  return `${source}_${createHash('sha256').update(key).digest('hex').slice(0, 16)}`;
}

/**
 * What is around that an integration would support. Scans only while someone subscribes to the
 * topic or a config flow asks. What was found stays known until the next scan, so that a flow can
 * start from it.
 */
export class Discovery {
  readonly #options: DiscoveryOptions;
  readonly #items = new Map<string, DiscoveredItem>();
  readonly #ignored: Set<string>;
  /** Ignored before, and not recognised when last seen: they are around but not worth a mention. */
  readonly #unrecognised = new Set<string>();
  /** Starts and stops of each scanner, one after the other. */
  readonly #turns = new Map<Scanner, Promise<void>>();
  readonly #scanners = new Map<string, 'scanning' | 'failed'>();
  /** How many need each scanner, and how to stop it. */
  readonly #runs = new Map<Scanner, { users: number; stop: () => void }>();
  #writer: TopicWriter | undefined;
  /** The keys of the topic each item takes, as claims come and go with integrations. */
  readonly #published = new Map<string, string[]>();

  constructor(options: DiscoveryOptions) {
    this.#options = options;
    this.#ignored = new Set(options.ignored.list().map((item) => item.id));
    options.state.define({
      name: DISCOVERY_TOPIC,
      permission: 'integrations.manage',
      intervalMs: 500,
      start: (writer) => {
        this.#writer = writer;
        const release = this.#acquire(options.scanners);
        this.refresh();
        return () => {
          this.#writer = undefined;
          this.#published.clear();
          release();
        };
      },
    });
  }

  get isScanning(): boolean {
    return this.#runs.size > 0;
  }

  list(): DiscoveredThing[] {
    const present = [...this.#items.values()].map((item) => this.#describe(item));
    const absent = this.#options.ignored
      .list()
      .filter(({ id }) => !this.#items.has(id) && !this.#unrecognised.has(id))
      .map(({ id, source, name }): DiscoveredThing => ({
        id,
        source,
        name,
        status: 'ignored',
        present: false,
        claims: [],
      }));
    return [...present, ...absent];
  }

  get(id: string): DiscoveredItem {
    const item = this.#items.get(id);
    if (!item) throw new ApiError(404, 'unknown_item', 'Nothing discovered has this id: scan again');
    return item;
  }

  setIgnored(id: string, isIgnored: boolean): DiscoveredThing[] {
    if (isIgnored) {
      const { source, name } = this.get(id);
      this.#options.ignored.insert({ id, source, name, ignoredAt: Date.now() });
      this.#ignored.add(id);
    } else {
      this.#options.ignored.delete(id);
      this.#ignored.delete(id);
    }
    this.refresh();
    return this.list();
  }

  /**
   * Scans for that long, only where its manifest says it can be found, then returns what the integration
   * claims and nothing covers yet.
   */
  async scanFor(integrationId: string, durationMs: number, signal: AbortSignal): Promise<DiscoveredItem[]> {
    const integration = this.#options.integrations.list().find(({ manifest }) => manifest.id === integrationId);
    const sources = new Set(integration?.manifest.discovery?.map(({ source }) => source));
    const release = this.#acquire(this.#options.scanners.filter(({ source }) => sources.has(source)));
    try {
      await sleep(durationMs, undefined, { signal });
    } finally {
      release();
    }
    return [...this.#items.values()].filter((item) => {
      const { status, claims } = this.#describe(item);
      return status !== 'configured' && claims.some(({ integration }) => integration === integrationId);
    });
  }

  /** Call when integrations or entries changed. */
  refresh(): void {
    for (const [source, state] of this.#scanners) this.#writer?.set(`scanner.${source}`, state);
    for (const [id, item] of this.#items) {
      if (this.#describe(item).claims.length > 0) {
        this.#publish(item);
        continue;
      }
      // The only integration that recognised it was removed.
      this.#unpublish(item);
      this.#items.delete(id);
    }
  }

  #describe(item: DiscoveredItem): DiscoveredThing {
    const id = toItemId(item);
    let status: DiscoveryStatus = this.#ignored.has(id) ? 'ignored' : 'new';
    if (this.#options.integrations.covers(id)) status = 'configured';
    return {
      id,
      source: item.source,
      name: item.name,
      status,
      present: true,
      claims: this.#options.integrations
        .list()
        .filter(({ manifest }) => claims(manifest, item))
        .map(({ manifest, enabled }) => ({ integration: manifest.id, name: manifest.name, enabled })),
    };
  }

  #publish(item: DiscoveredItem): void {
    if (!this.#writer) return;
    const { id, source, name, status, claims } = this.#describe(item);
    const values = {
      [`item.${id}.source`]: source,
      [`item.${id}.name`]: name,
      [`item.${id}.status`]: status,
      ...Object.fromEntries(claims.map(({ integration, enabled }) => [`item.${id}.claim.${integration}`, enabled])),
    };
    for (const key of this.#published.get(id) ?? []) if (!(key in values)) this.#writer.delete(key);
    this.#published.set(id, Object.keys(values));
    this.#writer.update(values);
  }

  #unpublish(item: DiscoveredItem): void {
    const id = toItemId(item);
    for (const key of this.#published.get(id) ?? []) this.#writer?.delete(key);
    this.#published.delete(id);
  }

  #acquire(scanners: readonly Scanner[]): () => void {
    for (const scanner of scanners) {
      const run = this.#runs.get(scanner);
      if (run) {
        run.users += 1;
        continue;
      }
      for (const [id, { source }] of this.#items) if (source === scanner.source) this.#items.delete(id);
      this.#runs.set(scanner, { users: 1, stop: this.#run(scanner) });
    }
    let isHeld = true;
    return () => {
      if (!isHeld) return;
      isHeld = false;
      for (const scanner of scanners) {
        const run = this.#runs.get(scanner)!;
        run.users -= 1;
        if (run.users > 0) continue;
        this.#runs.delete(scanner);
        run.stop();
      }
    };
  }

  #run(scanner: Scanner): () => void {
    const { source } = scanner;
    let isActive = true;
    const setState = (state: 'scanning' | 'failed') => {
      this.#scanners.set(source, state);
      this.#writer?.set(`scanner.${source}`, state);
    };
    const fail = (error: unknown) => {
      if (!isActive) return;
      this.#options.log.warn({ err: error, source }, 'scanner failed');
      setState('failed');
    };
    const takeTurn = (work: () => Promise<void>) => {
      this.#turns.set(scanner, (this.#turns.get(scanner) ?? Promise.resolve()).then(work).catch(fail));
    };

    let stop: (() => void | Promise<void>) | undefined;
    setState('scanning');
    takeTurn(async () => {
      if (!isActive) return;
      stop = await scanner.start({
        found: ({ key, name, properties }) => {
          if (!isActive) return;
          const item: DiscoveredItem = { source, key, name: name.slice(0, 128), properties };
          const id = toItemId(item);
          const known = this.#items.get(id);
          const [claim] = this.#describe(item).claims;
          if (known) this.#unpublish(known);
          if (!claim) {
            // Devices of neighbours, mostly: nothing can be done with them.
            this.#items.delete(id);
            if (this.#ignored.has(id)) this.#unrecognised.add(id);
            return;
          }
          this.#unrecognised.delete(id);
          item.name ||= claim.name;
          if (!known && this.#items.size >= MAX_ITEMS) return;
          this.#items.set(id, item);
          this.#publish(item);
        },
        lost: (key) => {
          const id = toItemId({ source, key });
          const item = this.#items.get(id);
          if (!isActive || !item) return;
          this.#unpublish(item);
          this.#items.delete(id);
        },
        failed: fail,
      });
    });
    return () => {
      isActive = false;
      takeTurn(async () => {
        await stop?.();
      });
    };
  }
}
