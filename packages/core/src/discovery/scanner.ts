import type { DiscoveredItem } from '@nexumplus/sdk';

export interface ScanReport {
  /** Also used to update an item already found. Without a name, it is only kept if an integration claims it. */
  found: (item: Omit<DiscoveredItem, 'source'>) => void;
  lost: (key: string) => void;
  /** It cannot go on: Bluetooth was turned off, for example. */
  failed: (error: unknown) => void;
}

/**
 * Looks for things on one kind of link. Started only while someone wants to see what is around, so it
 * should load whatever is heavy in `start`.
 */
export interface Scanner {
  /** Lower case letters, digits and underscores: `bluetooth`, `mdns`, `serial`. */
  readonly source: string;
  /** Returns how to stop. */
  start(report: ScanReport): (() => void | Promise<void>) | Promise<() => void | Promise<void>>;
}
