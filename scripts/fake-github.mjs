// Stands for GitHub, for development: serves a folder on this machine only. See "Trying the store without GitHub" in
// docs/store-index.md, and packages/core/test/fake-github.ts for what the folder holds.
import { resolve } from 'node:path';
import { startFakeGitHub } from '../packages/core/test/fake-github.ts';

const [folder, port = '8700'] = process.argv.slice(2);
if (!folder) {
  console.error('Usage: node scripts/fake-github.mjs <folder> [port]');
  process.exit(1);
}
const { origin } = await startFakeGitHub(resolve(folder), Number(port));
console.log(`Serving ${resolve(folder)}\nStart the server with NEXUM_DEV_GITHUB=${origin}`);
