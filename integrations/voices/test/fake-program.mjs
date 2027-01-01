// Stands for piper: a real process, for what only a real one can tell. It writes what it was given in the folder of the
// second argument, and nothing of it is a shell, so what arrives is what was sent.
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

const [, , , folder, ...args] = process.argv;
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
appendFileSync(join(folder, 'log.jsonl'), `${JSON.stringify({ pid: process.pid, args, text: Buffer.concat(chunks).toString('utf8') })}\n`);
process.stdout.write(Buffer.alloc(2_000, 1));
if (chunks.some((chunk) => chunk.includes('LONG'))) setInterval(() => {}, 1_000);
