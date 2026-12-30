import { readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { SDK_API_VERSION, type ManifestCard } from '@nexumplus/sdk';
import { ApiError } from '../api/errors.ts';
import { API_PREFIX } from '../api/prefix.ts';
import type { DeviceCard } from '../api/types.ts';
import type { CompleteDescriptor } from '../devices/descriptor.ts';
import type { InstalledIntegration } from './manifests.ts';

/** Far more than a card needs, and little enough to be read at once. */
const MAX_MODULE_BYTES = 1024 * 1024;

/** The cards integrations bring: those a device can be shown with, and the JavaScript of the custom ones. */
export class IntegrationCards {
  readonly #installed: ReadonlyMap<string, InstalledIntegration>;

  constructor(installed: ReadonlyMap<string, InstalledIntegration>) {
    this.#installed = installed;
  }

  /**
   * What a dashboard can show a device with. A stored description may still list a custom card that an update
   * of the integration took away: it is left out.
   */
  of(integrationId: string, { cards }: Pick<CompleteDescriptor, 'cards'>): DeviceCard[] {
    return cards.flatMap((card): DeviceCard[] => {
      if (card.type === 'blocks') return [card];
      const declared = this.#find(integrationId, card.key);
      if (!declared) return [];
      const version = encodeURIComponent(this.versionOf(integrationId));
      const module = `${API_PREFIX}/integrations/${integrationId}/cards/${card.key}?version=${version}`;
      return [{ type: 'custom', key: card.key, name: declared.name, module }];
    });
  }

  /** Throws when a description lists a custom card that the manifest does not have. */
  requireDeclared(integrationId: string, { cards }: CompleteDescriptor): void {
    const unknown = cards.find(({ type, key }) => type === 'custom' && !this.#find(integrationId, key));
    if (unknown) throw new Error(`Card "${unknown.key}" is not among the "cards" of the manifest`);
  }

  /** What browsers keep a module under. Of a community integration, the version number is not enough to tell its content. */
  versionOf(integrationId: string): string {
    const { manifest, community } = this.#installed.get(integrationId) ?? {};
    return `${manifest?.version ?? ''}${community ? `_${community.build}` : ''}`;
  }

  /** The file the manifest declares for this card, and no other. Whether the integration is enabled is for the caller. */
  async readModule(integrationId: string, key: string): Promise<Buffer> {
    const card = this.#find(integrationId, key);
    if (!card) throw new ApiError(404, 'unknown_card', 'This integration has no such card');
    const missing = new ApiError(404, 'card_file_missing', 'The file of this card is missing or cannot be used');
    try {
      const root = await realpath(this.#installed.get(integrationId)!.path);
      const file = join(root, card.module);
      // A link could lead to anything, out of the folder included.
      if ((await realpath(file)) !== file) throw missing;
      const info = await stat(file);
      if (!info.isFile() || info.size > MAX_MODULE_BYTES) throw missing;
      return await readFile(file);
    } catch (error) {
      if (error === missing || (error as NodeJS.ErrnoException).code) throw missing;
      throw error;
    }
  }

  #find(integrationId: string, key: string): ManifestCard | undefined {
    const manifest = this.#installed.get(integrationId)?.manifest;
    // Written for another version of the SDK, its code is not used either.
    if (manifest?.apiVersion !== SDK_API_VERSION) return undefined;
    return manifest.cards?.find((card) => card.key === key);
  }
}
