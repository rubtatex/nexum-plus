import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toUuid, TRANSPORTS, type DiscoveryMatcher, type IntegrationManifest, type Transport } from '@nexumplus/sdk';
import type { FastifyBaseLogger } from 'fastify';
import { Type } from 'typebox';
import { Value } from 'typebox/value';

const Text = Type.String({ minLength: 1, maxLength: 256 });

const ManifestSchema = Type.Object({
  id: Type.String({ pattern: '^[a-z][a-z0-9_]*$', maxLength: 64 }),
  name: Text,
  description: Type.Optional(Text),
  version: Text,
  apiVersion: Type.Integer(),
  official: Type.Boolean(),
  transports: Type.Optional(Type.Array(Type.Enum([...TRANSPORTS]), { uniqueItems: true })),
  discovery: Type.Optional(
    Type.Array(
      Type.Object({
        source: Text,
        properties: Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()]), {
          minProperties: 1,
        }),
      }),
    ),
  ),
  cards: Type.Optional(
    Type.Array(
      Type.Object(
        {
          key: Type.String({ pattern: '^[a-z][a-z0-9_]*$', maxLength: 64 }),
          name: Type.String({ minLength: 1, maxLength: 128 }),
          // Leaves no way to name a parent folder, a hidden file or a drive.
          module: Type.String({ pattern: '^([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+(\\.[A-Za-z0-9_-]+)*\\.m?js$', maxLength: 256 }),
        },
        { additionalProperties: false },
      ),
      { maxItems: 32 },
    ),
  ),
});

/**
 * What each scanner tells, and the transport it goes with. A misspelt property would otherwise never match
 * and nobody would know why. Other sources belong to demonstrations and tests.
 */
const SOURCES: Partial<Record<string, { transport: Transport; properties: Record<string, 'string' | 'number'> }>> = {
  serial: {
    transport: 'serial',
    properties: { vendorId: 'string', productId: 'string', serialNumber: 'string', manufacturer: 'string' },
  },
  bluetooth: {
    transport: 'bluetooth',
    properties: { name: 'string', service: 'string', manufacturerId: 'number' },
  },
  mdns: { transport: 'network', properties: { type: 'string', name: 'string', txt: 'string' } },
};

export interface InstalledIntegration {
  manifest: IntegrationManifest;
  path: string;
  /** Only for one the store installed. `build` tells its content from any other under the same version number. */
  community?: { build: string };
}

/** Checks a manifest and returns it in the form the server uses. Throws when it is not acceptable. */
export function parseManifest(manifest: unknown): IntegrationManifest {
  if (!Value.Check(ManifestSchema, manifest)) {
    const [error] = Value.Errors(ManifestSchema, manifest);
    throw new Error(`${error?.instancePath || '/'} ${error?.message}`);
  }
  const cardKeys = manifest.cards?.map(({ key }) => key) ?? [];
  if (new Set(cardKeys).size < cardKeys.length) throw new Error('Two cards have the same key');
  const discovery = manifest.discovery?.map((matcher) => checkMatcher(matcher, manifest.transports ?? []));
  return { ...manifest, ...(discovery && { discovery }) };
}

/** Reads the manifest of every integration in the folder, and nothing else of them. */
export function readManifests(folder: string, log: FastifyBaseLogger): Map<string, InstalledIntegration> {
  const found = new Map<string, InstalledIntegration>();
  if (!existsSync(folder)) return found;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    const file = join(path, 'manifest.json');
    if (!entry.isDirectory() || !existsSync(file)) continue;
    try {
      const manifest = parseManifest(JSON.parse(readFileSync(file, 'utf8')));
      if (manifest.id !== entry.name) throw new Error(`Its folder must be named "${manifest.id}"`);
      found.set(manifest.id, { manifest, path });
    } catch (error) {
      // One bad integration must not prevent the others, nor the server, from starting.
      log.error({ err: error, file }, 'integration ignored: bad manifest');
    }
  }
  return found;
}

/** Service types looked for on the local network, by any integration. */
export function listMdnsTypes(manifests: readonly IntegrationManifest[]): string[] {
  return manifests
    .flatMap(({ discovery = [] }) => discovery)
    .filter(({ source }) => source === 'mdns')
    .map(({ properties }) => String(properties.type));
}

function checkMatcher(matcher: DiscoveryMatcher, transports: readonly Transport[]): DiscoveryMatcher {
  const { source, properties } = matcher;
  const known = SOURCES[source];
  if (!known) return matcher;
  if (!transports.includes(known.transport)) {
    throw new Error(`Discovery by ${source} needs the transport "${known.transport}"`);
  }
  for (const [name, value] of Object.entries(properties)) {
    if (!Object.hasOwn(known.properties, name)) throw new Error(`Discovery by ${source} has no property "${name}"`);
    if (typeof value !== known.properties[name]) throw new Error(`"${name}" must be a ${known.properties[name]}`);
  }
  if (source === 'mdns' && !/^_[a-z0-9_-]+\._(tcp|udp)$/i.test(String(properties.type))) {
    throw new Error('Discovery by mdns needs a "type" such as "_http._tcp"');
  }
  // Written here in the only form the scanner uses.
  if (source === 'bluetooth' && typeof properties.service === 'string') {
    return { source, properties: { ...properties, service: toUuid(properties.service) } };
  }
  return matcher;
}
