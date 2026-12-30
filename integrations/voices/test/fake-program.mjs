// Stands for piper, espeak-ng and aplay: which one is the first argument. It writes what it was given in the
// folder of the second one, and nothing of it is a shell, so what arrives is what was sent.
import { appendFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const [, , program, folder, ...args] = process.argv;
const name = basename(program);
const record = (event) => appendFileSync(join(folder, 'log.jsonl'), `${JSON.stringify({ name, pid: process.pid, args, ...event })}\n`);

if (args[0] === '-L') {
  process.stdout.write('null\n    Discard all samples\nplughw:CARD=vc4hdmi,DEV=0\n    vc4-hdmi, MAI PCM\n    More words\n');
} else if (args[0] === '--voices') {
  process.stdout.write(
    'Pty Language       Age/Gender VoiceName          File                 Other Languages\n' +
      ' 5  de              --/M      German             gmw/de               \n' +
      ' 5  fr-fr           --/M      French_(France)    roa/fr               (fr 5)\n',
  );
} else {
  record({ event: 'start' });
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const input = Buffer.concat(chunks);
  if (name === 'aplay') {
    record({ event: 'played', size: input.length, first: input.length >= 2 ? input.readInt16LE(0) : null });
  } else {
    const text = input.toString('utf8');
    record({ event: 'read', text });
    if (text.includes('BROKEN')) {
      process.stderr.write('no such phoneme');
      process.exit(3);
    }
    const samples = Buffer.alloc(2_000);
    for (let at = 0; at < samples.length; at += 2) samples.writeInt16LE(1_000, at);
    // An odd cut, as a pipe may do.
    process.stdout.write(samples.subarray(0, 1_001));
    process.stdout.write(samples.subarray(1_001));
    if (text.includes('LONG')) setInterval(() => {}, 1_000);
  }
}
