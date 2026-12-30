// Keeps `surface.txt`: everything an integration can see of the SDK, as declarations without comments. A test compares it with
// the source, so that nothing changes there by accident. After having raised the version in package.json: `npm run surface -w
// @nexumplus/sdk`. `-- --reprint` accepts another text for the same version: only when the compiler writes the same types otherwise.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replaceAll('\\', '/');
const RECORD = `${ROOT}surface.txt`;

export const readVersion = () => JSON.parse(readFileSync(`${ROOT}package.json`, 'utf8')).version;
export const readRecord = () => readFileSync(RECORD, 'utf8').replaceAll('\r\n', '\n');

/** What is reached from the entry points, whichever file it is in. */
export function describeSurface() {
  const { exports } = JSON.parse(readFileSync(`${ROOT}package.json`, 'utf8'));
  const entries = Object.entries(exports).map(([name, { types }]) => [name, types.replace('./', ROOT)]);
  const { config } = ts.readConfigFile(`${ROOT}tsconfig.json`, ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, ROOT);
  const program = ts.createProgram(entries.map(([, file]) => file), { ...options, noEmit: false, declaration: true, emitDeclarationOnly: true, removeComments: true, outDir: `${ROOT}out` });
  const files = new Map();
  program.emit(undefined, (path, text) => files.set(path.replaceAll('\\', '/').replace(`${ROOT}out/`, '').replace(/^src\//, ''), text.replaceAll('\r\n', '\n').trim()));
  const names = entries.map(([name, file]) => `${name}: ${file.replace(`${ROOT}src/`, '')}`);
  const parts = [...files].sort(([one], [other]) => (one < other ? -1 : 1)).map(([name, text]) => `// ${name}\n${text}`);
  return `@nexumplus/sdk ${readVersion()}\n${names.join('\n')}\n\n${parts.join('\n\n')}\n`;
}

/** Without the version, on the first line. */
export const withoutVersion = (surface) => surface.slice(surface.indexOf('\n'));

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let record = '';
  try {
    record = readRecord();
  } catch {
    // The first time.
  }
  const surface = describeSurface();
  const isSameVersion = record.split('\n', 1)[0] === surface.split('\n', 1)[0];
  if (isSameVersion && withoutVersion(record) !== withoutVersion(surface) && !process.argv.includes('--reprint')) {
    console.error('What the SDK exports changed: raise its version in packages/sdk/package.json first. README.md tells which number.');
    process.exit(1);
  }
  writeFileSync(RECORD, surface);
  console.log(`${RECORD} is that of ${readVersion()}`);
}
