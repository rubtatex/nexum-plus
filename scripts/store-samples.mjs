// Fills a folder for `fake-github.mjs`: a sample integration in two versions, one whose update fails, and archives that
// must be refused. See "Trying the store without GitHub" in docs/store-index.md.
import { resolve } from 'node:path';
import { writeSamples } from '../packages/core/test/store-samples.ts';

const [folder] = process.argv.slice(2);
if (!folder) {
  console.error('Usage: node --conditions=development scripts/store-samples.mjs <folder>');
  process.exit(1);
}
await writeSamples(resolve(folder));
console.log(`Written to ${resolve(folder)}`);
