import { readFileSync } from 'node:fs';

// `src/` and `dist/` are both one level below the package file.
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

export const VERSION = manifest.version;
