import type { Transport } from './transports.ts';

/**
 * Version of the integration API, and the first number of the version of this package. Raised only by a change an
 * integration must follow: a server refuses one written for another number, and says so.
 */
export const SDK_API_VERSION = 1;

/**
 * `manifest.json`, at the root of the integration's folder. The server reads it to list the
 * integration and to recognise what it supports, without loading any of its code.
 */
export interface IntegrationManifest {
  /** Lower case letters, digits and underscores; also the name of the folder. */
  id: string;
  name: string;
  description?: string;
  version: string;
  /** The `SDK_API_VERSION` the integration was written for. */
  apiVersion: number;
  /** Ships with the server. */
  official: boolean;
  /** What it uses to reach its devices. Nothing else is given to it. */
  transports?: Transport[];
  /** What the integration claims among discovered things. One matching entry is enough. */
  discovery?: DiscoveryMatcher[];
  /** Cards drawn by JavaScript, 32 at most. A device has one when its description lists it. */
  cards?: ManifestCard[];
}

/** See `@nexumplus/sdk/card` for what the file must export. */
export interface ManifestCard {
  /** Lower case letters, digits and underscores. */
  key: string;
  name: string;
  /**
   * One file in the folder of the integration, such as `cards/dial.js`: letters, digits, dashes and underscores,
   * ending in `.js` or `.mjs`. Nothing else of the folder can be reached, so it cannot import another file.
   */
  module: string;
}

export type DiscoveryProperty = string | number | boolean | string[];

/** Something a scanner found. `source` and `key` together identify it for good. */
export interface DiscoveredItem {
  /** Where it was found: `serial`, `bluetooth` or `mdns`. */
  source: string;
  /** Stable within the source: a Bluetooth address, a serial number… */
  key: string;
  name: string;
  /** What matchers look at. Their names depend on the source: see `DiscoveryMatcher`. */
  properties: Record<string, DiscoveryProperty>;
}

/**
 * Properties per source, all optional except `type`:
 * - `serial`: `vendorId`, `productId` (four hexadecimal digits), `serialNumber`, `manufacturer`;
 * - `bluetooth`: `name`, `service` (uuid in any form), `manufacturerId` (a number);
 * - `mdns`: `type` (`_http._tcp`), `name`, `txt` (`key=value`).
 *
 * The transport must be declared too: `network` for `mdns`.
 */
export interface DiscoveryMatcher {
  source: string;
  /**
   * Every property listed must match. Text ignores case and may contain `*` for any characters. When
   * the property found is a list, one matching element is enough.
   */
  properties: Record<string, string | number | boolean>;
}
