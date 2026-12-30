#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { packIntegration } from './pack.ts';

/** `npx nexumplus-pack <folder of the integration> [folder to write to]` */
const [source = '.', output = '.'] = process.argv.slice(2);

try {
  const packed = await packIntegration(resolve(source));
  const file = join(resolve(output), packed.fileName);
  await mkdir(resolve(output), { recursive: true });
  await writeFile(file, packed.archive);
  for (const warning of packed.warnings) console.warn(`Warning: ${warning}`);
  console.log(`${file}\n  ${packed.files.length} files, ${packed.archive.length} bytes`);
  console.log(`  sha256:${packed.sha256}\n  Attach it to a release tagged ${packed.tag}, under this name.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
