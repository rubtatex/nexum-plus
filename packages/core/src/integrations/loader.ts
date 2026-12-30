import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SDK_API_VERSION, type Integration } from '@nexumplus/sdk';
import type { InstalledIntegration } from './manifests.ts';

const IS_RUNNING_FROM_SOURCE = import.meta.url.endsWith('.ts');

/**
 * Imports the code of an integration: `dist/index.js`, or `src/index.ts` for one of the repository when the core is not
 * built either.
 */
export async function loadIntegration({ manifest, path, community }: InstalledIntegration): Promise<Integration> {
  if (manifest.apiVersion !== SDK_API_VERSION) {
    throw new Error(`Written for version ${manifest.apiVersion} of the SDK; this server has ${SDK_API_VERSION}`);
  }
  const source = join(path, 'src', 'index.ts');
  const file = IS_RUNNING_FROM_SOURCE && !community && existsSync(source) ? source : join(path, 'dist', 'index.js');
  const module = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as { default?: Partial<Integration> };
  const integration = module.default;
  for (const name of ['createFlow', 'parseEntry', 'setup'] as const) {
    if (typeof integration?.[name] !== 'function') throw new Error(`Its default export has no ${name}()`);
  }
  return integration as Integration;
}
