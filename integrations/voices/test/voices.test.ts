import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FlowResult, FormValues, IntegrationManifest } from '@nexumplus/sdk';
import { textsOf } from '@nexumplus/sdk/testing';
import { FakeAudioSystem, FakeProcess, startTestCore } from '@nexumplus/core/testing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { describeVoice } from '../src/descriptor.ts';
import { toSpokenText } from '../src/engines.ts';
import { parseEntry } from '../src/entry.ts';
import { parseLanguages } from '../src/flow.ts';
import type { System } from '../src/system.ts';
import { createVoices } from '../src/voices.ts';
import { WavReader } from '../src/wav.ts';

const ROOT = new URL('../', import.meta.url);
const FAKE_PROGRAM = fileURLToPath(new URL('fake-program.mjs', import.meta.url));
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, ROOT), 'utf8')) as unknown;

const LANGUAGES =
  'Pty Language       Age/Gender VoiceName          File                 Other Languages\n' +
  ' 5  de              --/M      German             gmw/de               \n' +
  ' 5  fr-fr           --/M      French_(France)    roa/fr               (fr 5)\n';
const SAMPLES = Buffer.from(new Int16Array(1_000).fill(1_000).buffer);

/** As eSpeak NG writes it to a pipe: it does not know the length, and says something else first. */
function toWav(samples: Buffer, { rate = 22_050, dataSize = 0x7fff_f000, bits = 16 } = {}): Buffer {
  const header = Buffer.alloc(56);
  header.write('RIFF', 0);
  header.writeUInt32LE(0x7fff_f024, 4);
  header.write('WAVELIST', 8);
  header.writeUInt32LE(3, 16);
  header.write('fmt ', 24);
  header.writeUInt32LE(16, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(1, 34);
  header.writeUInt32LE(rate, 36);
  header.writeUInt16LE(bits, 46);
  header.write('data', 48);
  header.writeUInt32LE(dataSize, 52);
  return Buffer.concat([header, samples]);
}

/** Engines that only exist here. One goes on for ever when its text has LONG, and breaks when it has BROKEN. */
function launchEngine(program: string, args: readonly string[]): FakeProcess {
  const engine = new FakeProcess(args);
  const isEspeak = program.endsWith('espeak-ng');
  if (args[0] === '--voices') {
    engine.stdout.write(LANGUAGES);
    engine.exit(0);
    return engine;
  }
  void engine.isFed.then(() => {
    const text = engine.received.toString('utf8');
    if (text.includes('BROKEN')) {
      engine.stderr.write('no such phoneme');
      engine.exit(3);
      return;
    }
    const said = isEspeak ? toWav(SAMPLES) : SAMPLES;
    // An odd cut, as a pipe may do.
    engine.stdout.write(said.subarray(0, 1_001));
    engine.stdout.write(said.subarray(1_001));
    if (!text.includes('LONG')) engine.exit(0);
  });
  return engine;
}

/** A machine that has these engines. */
function createMachine({ programs = ['piper', 'espeak-ng'], ...more }: { programs?: string[] } & Partial<System> = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'nexum-voices-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  const bin = join(folder, 'bin');
  mkdirSync(bin);
  for (const program of programs) {
    writeFileSync(join(bin, program), '');
    chmodSync(join(bin, program), 0o755);
  }
  const model = join(folder, 'fr_FR-test.onnx');
  writeFileSync(model, 'model');
  writeFileSync(`${model}.json`, JSON.stringify({ audio: { sample_rate: 16_000 } }));

  const engines: FakeProcess[] = [];
  const launched: string[][] = [];
  const system: System = {
    platform: 'linux',
    directories: [bin],
    maxSpeakingMs: 60_000,
    launch: (program, args) => {
      launched.push([program, ...args]);
      const engine = launchEngine(program, args);
      engines.push(engine);
      return engine.asChild();
    },
    ...more,
  };
  return { folder, bin, model, system, engines, launched, piper: join(bin, 'piper'), sound: new FakeAudioSystem() };
}

type Machine = ReturnType<typeof createMachine>;

/** The real server, around the integration with the programs of that machine. */
async function startCore({ folder, system, sound }: Machine) {
  const integration = join(folder, 'integrations', 'voices');
  mkdirSync(join(integration, 'src'), { recursive: true });
  writeFileSync(join(integration, 'manifest.json'), JSON.stringify(readJson('manifest.json')));
  // The tests of this file run one after the other.
  writeFileSync(join(integration, 'src', 'index.ts'), 'export default globalThis.voicesUnderTest;\n');
  Object.assign(globalThis, { voicesUnderTest: createVoices(system) });
  const core = await startTestCore({ integrationsPath: join(folder, 'integrations'), audio: { system: sound } });
  let isClosed = false;
  const close = async () => {
    if (!isClosed) await core.close();
    isClosed = true;
  };
  onTestFinished(close);
  return { ...core, close };
}

const ENGINE_STEP = { name: 'Voice', engine: 'piper' };
const piperAnswers = ({ piper, model }: Machine): FormValues[] => [ENGINE_STEP, { program: piper, model }];

async function startSpeaking(machine: Machine, answers = piperAnswers(machine)) {
  const core = await startCore(machine);
  expect(await core.configure('voices', answers)).toMatchObject({ type: 'created', entry: { status: 'ready' } });
  expect(core.state('voice')).toMatchObject({ available: true, 'attribute.status': 'silent', 'capability.volume': 100 });
  machine.launched.length = 0;
  machine.engines.length = 0;
  return core;
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const waitFor = (check: () => void) => vi.waitFor(check, { timeout: 5_000, interval: 5 });
const waitForSilence = (core: Awaited<ReturnType<typeof startCore>>) =>
  waitFor(() => expect(core.state('voice')).toMatchObject({ 'attribute.status': 'silent', 'capability.speech': '' }));
const running = (processes: FakeProcess[]) => processes.map(({ isRunning }) => isRunning);

describe('The voices integration', () => {
  it('has every text in French and German', async () => {
    const steps: FlowResult[] = [];
    const visit = async (machine: Machine, answers: FormValues[]) => {
      const core = await startCore(machine);
      const view = await core.configure('voices', answers);
      if (view.type === 'form' || view.type === 'aborted') steps.push({ ...view, ...(view.type === 'aborted' && { type: 'abort' }) } as FlowResult);
      await core.close();
    };
    const machine = createMachine();
    const { piper, model } = machine;
    await visit(createMachine({ platform: 'win32' }), []);
    await visit(createMachine({ programs: [] }), [{ ...ENGINE_STEP, engine: 'espeak' }]);
    await visit(machine, [{ ...ENGINE_STEP, engine: 'espeak' }]);
    for (const [program, voice] of [['/bin/sh', model], [piper, '/etc/passwd'], ['/nowhere/piper', model], [piper, '/nowhere/a.onnx']]) {
      await visit(machine, [ENGINE_STEP, { program: program!, model: voice! }]);
    }
    rmSync(`${model}.json`);
    await visit(machine, piperAnswers(machine));
    expect(steps).toHaveLength(8);

    const entry = parseEntry({ name: 'Voice', engine: 'espeak', language: 'fr' });
    const others = ['The engine could not speak with this voice', 'espeak-ng does not work on the server'];
    const texts = [...textsOf(readJson('manifest.json') as IntegrationManifest, describeVoice('id', entry), ...steps), ...others];
    // These come from the machine, as they are.
    const fromMachine = ['German', 'French (France)'];
    for (const language of ['fr', 'de']) {
      const translations = readJson(`translations/${language}.json`) as Record<string, string>;
      expect(texts.filter((text) => !fromMachine.includes(text) && !(text in translations)), language).toEqual([]);
    }
  }, 20_000);

  it('loads as it is on this machine', async () => {
    const core = await startTestCore({ integrationsPath: fileURLToPath(new URL('../', ROOT)) });
    onTestFinished(core.close);
    const view = await core.configure('voices');
    if (process.platform === 'linux') expect(view.type).toBe('form');
    else expect(view).toMatchObject({ type: 'aborted', reason: 'not_supported' });
  });
});

describe('The flow', () => {
  const codeOf = async (machine: Machine, answers: FormValues[]) => {
    const core = await startCore(machine);
    const view = await core.configure('voices', answers);
    if (view.type === 'aborted') return view.reason;
    return view.type === 'form' ? view.errors.map(({ field, code }) => `${field}: ${code}`) : view.type;
  };

  it('says which program or file is missing', async () => {
    const espeak = [{ ...ENGINE_STEP, engine: 'espeak' }];
    expect(await codeOf(createMachine({ programs: ['piper'] }), espeak)).toEqual(['engine: not_found']);
    const machine = createMachine();
    const { bin, piper, model } = machine;
    const withPiper = (program: string, voice: string) => codeOf(machine, [ENGINE_STEP, { program, model: voice }]);
    expect(await withPiper(join(bin, '..', 'piper'), model)).toEqual(['program: not_found']);
    expect(await withPiper('piper', model)).toEqual(['program: not_found']);
    expect(await withPiper(piper, join(bin, 'other.onnx'))).toEqual(['model: not_found']);
    mkdirSync(join(bin, 'folder.onnx'));
    expect(await withPiper(piper, join(bin, 'folder.onnx'))).toEqual(['model: not_found']);
    expect(await withPiper(join(bin, 'espeak-ng'), model)).toEqual(['program: not_piper']);
    expect(machine.launched).toEqual([]);
  }, 20_000);

  it('needs no output on the server, and tries the voice without playing it', async () => {
    const machine = createMachine();
    machine.sound.hasPlayer = false;
    expect(await codeOf(machine, piperAnswers(machine))).toBe('created');
    expect(machine.engines.map(({ received }) => received.toString())).toEqual(['Nexum\n']);
    expect(machine.sound.played).toEqual([]);
  });

  it('refuses a voice that makes no sound', async () => {
    const machine = createMachine();
    machine.system.launch = (_program, args) => {
      const engine = new FakeProcess(args);
      engine.exit(0);
      return engine.asChild();
    };
    expect(await codeOf(machine, piperAnswers(machine))).toEqual(['undefined: failed']);
  });

  it('reads the languages eSpeak NG lists', () => {
    expect(parseLanguages(' 2  en-gb           --/M      English_(Great_Britain) gmw/en (en 2)\n 5  -x  --/M  Bad  x\n')).toEqual([
      { value: 'en-gb', label: 'English (Great Britain)' },
    ]);
  });

  it('never keeps a program of another name', () => {
    const data = { name: 'Voice', engine: 'piper', program: '/usr/bin/piper', model: '/v/a.onnx' };
    expect(parseEntry(data)).toMatchObject({ volume: 100, rate: 100, voice: { program: '/usr/bin/piper' } });
    // What an earlier version kept is no longer looked at.
    expect(parseEntry({ ...data, output: 'default' })).not.toHaveProperty('output');
    for (const wrong of [{ program: '/bin/sh' }, { model: '/v/--help' }, { engine: 'sh' }]) {
      expect(() => parseEntry({ ...data, ...wrong })).toThrow();
    }
  });
});

describe('WAV as it comes', () => {
  const read = async (chunks: Buffer[]) => {
    const reader = new WavReader();
    for (const chunk of chunks) reader.write(chunk);
    reader.end();
    const samples: Buffer[] = [];
    for await (const chunk of reader) samples.push(chunk as Buffer);
    return { format: await reader.format, samples: Buffer.concat(samples) };
  };

  it('gives the format and the samples, however it is cut and whatever length it announces', async () => {
    const samples = Buffer.from([1, 2, 3, 4]);
    for (const dataSize of [0, 4, 0x7fff_f000, 0xffff_ffff]) {
      const wav = toWav(samples, { dataSize });
      expect(await read([...wav].map((byte) => Buffer.from([byte])))).toEqual({
        format: { encoding: 's16le', sampleRate: 22_050, channels: 1 },
        samples,
      });
    }
    // Something else may follow them.
    expect((await read([toWav(Buffer.concat([samples, Buffer.from('LIST')]), { dataSize: 4 })])).samples).toEqual(samples);
  });

  it('refuses anything else', async () => {
    await expect(read([Buffer.from('not a file of sound')])).rejects.toThrow('did not write a WAV');
    await expect(read([toWav(SAMPLES, { bits: 8 })])).rejects.toThrow('not of 16 bits');
    await expect(read([])).rejects.toThrow('wrote no sound');
  });
});

describe('A voice', () => {
  it('gets the text on its standard input only, whatever it contains', async () => {
    const machine = createMachine();
    machine.system.launch = (program, args) => spawn(process.execPath, [FAKE_PROGRAM, program, machine.folder, ...args], { shell: false, stdio: 'pipe' });
    const core = await startSpeaking(machine);
    const text = `--help "; rm -rf / #' $(reboot) \`id\` && | > %PATH% \\ é 日本 ) (SayText "x")`;
    expect(await core.send('voice', 'speech', `${text}\nsecond line`)).toMatchObject({ delivery: 'sent' });
    await vi.waitFor(() => expect(core.state('voice')).toMatchObject({ 'attribute.status': 'silent', 'capability.speech': '' }), 20_000);
    const lines = readFileSync(join(machine.folder, 'log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { args: string[]; text: string });
    expect(lines.at(-1)).toMatchObject({ text: `${text} second line\n`, args: ['--model', machine.model, '--output-raw', '--length-scale', '1.000'] });
  }, 40_000);

  it('is heard on the output of the server, with the rate of its model', async () => {
    const machine = createMachine();
    const core = await startSpeaking(machine);
    await core.send('voice', 'speech', 'Hello');
    await waitForSilence(core);
    expect(machine.sound.played.map(({ args }) => args)).toEqual([['-q', '-D', 'default', '-t', 'raw', '-f', 'S16_LE', '-c', '1', '-r', '16000', '-']]);
    expect(machine.sound.played[0]!.received).toEqual(SAMPLES);
    expect(machine.launched).toEqual([[machine.piper, '--model', machine.model, '--output-raw', '--length-scale', '1.000']]);
  });

  it('follows the volume and the speed, and keeps them', async () => {
    const machine = createMachine();
    const core = await startSpeaking(machine);
    await core.send('voice', 'volume', 50);
    await core.send('voice', 'rate', 200);
    await core.send('voice', 'speech', 'Hello');
    await waitForSilence(core);
    const { received } = machine.sound.played[0]!;
    expect([received.length, received.readInt16LE(0), received.readInt16LE(1_998)]).toEqual([2_000, 500, 500]);
    expect(machine.launched[0]).toContain('0.500');
    const record = () => core.server.integrations.listEntries()[0]!.record;
    await waitFor(() => expect(record().data).toMatchObject({ volume: 50, rate: 200 }));
    await core.server.integrations.reloadEntry(record().id);
    expect(core.state('voice')).toMatchObject({ 'capability.volume': 50, 'capability.rate': 200 });
  });

  it('speaks with eSpeak NG, at the rate it says', async () => {
    const machine = createMachine();
    const core = await startSpeaking(machine, [{ ...ENGINE_STEP, engine: 'espeak' }, { language: 'fr-fr' }]);
    await core.send('voice', 'volume', 40);
    await core.send('voice', 'speech', 'Bonjour');
    await waitForSilence(core);
    expect(machine.launched).toEqual([
      [join(machine.bin, 'espeak-ng'), '-v', 'fr-fr', '-a', '40', '-s', '175', '-b', '1', '--stdin', '--stdout'],
    ]);
    const [played] = machine.sound.played;
    expect(played!.args).toContain('22050');
    // Its own volume: the samples are as it wrote them.
    expect(played!.received).toEqual(SAMPLES);
  });

  it('is silenced by the general stop, which only ends its own programs', async () => {
    const machine = createMachine();
    const pids: number[] = [];
    machine.system.launch = (program, args) => {
      const child = spawn(process.execPath, [FAKE_PROGRAM, program, machine.folder, ...args], { shell: false, stdio: 'pipe' });
      pids.push(child.pid!);
      return child;
    };
    const core = await startSpeaking(machine);
    const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    onTestFinished(() => void bystander.kill());
    await core.send('voice', 'speech', 'LONG');
    await vi.waitFor(() => expect(machine.sound.played[0]?.received.length).toBe(2_000), 20_000);
    expect(core.state('voice')).toMatchObject({ 'attribute.status': 'speaking', 'capability.speech': 'LONG', 'sound.server:default': 'playing' });
    expect(isAlive(pids.at(-1)!)).toBe(true);

    expect((await core.stop()).devices).toEqual([{ id: 'voice', outcome: 'confirmed', kept: [] }]);
    expect(isAlive(pids.at(-1)!)).toBe(false);
    expect(running(machine.sound.played)).toEqual([false]);
    expect(isAlive(bystander.pid!)).toBe(true);
    expect(core.state('voice')).toMatchObject({ 'attribute.status': 'silent', 'capability.speech': '' });
    expect(core.state('voice')).not.toHaveProperty('sound.server:default');
    await expect(core.send('voice', 'speech', 'Hello')).rejects.toMatchObject({ code: 'general_stop_active' });
  }, 40_000);

  it('says the latest text, and stops when asked or closed', async () => {
    const machine = createMachine();
    const core = await startSpeaking(machine);
    await core.send('voice', 'speech', 'LONG one');
    await core.send('voice', 'speech', 'LONG two');
    expect(running(machine.engines)).toEqual([false, true]);
    await waitFor(() => expect(running(machine.sound.played).filter(Boolean)).toHaveLength(1));
    expect(core.state('voice')).toMatchObject({ 'attribute.status': 'speaking', 'capability.speech': 'LONG two' });

    await core.send('voice', 'stop_speaking');
    expect([...running(machine.engines), ...running(machine.sound.played)]).not.toContain(true);
    await waitForSilence(core);

    await core.send('voice', 'speech', 'LONG three');
    expect(running(machine.engines)).toEqual([false, false, true]);
    await core.close();
    expect([...running(machine.engines), ...running(machine.sound.played)]).not.toContain(true);
  });

  it('is bounded in length and in time', async () => {
    const machine = createMachine({ maxSpeakingMs: 100 });
    const core = await startSpeaking(machine);
    await expect(core.send('voice', 'speech', 'a'.repeat(501))).rejects.toMatchObject({ code: 'value_out_of_range' });
    expect(machine.launched).toEqual([]);
    await core.send('voice', 'speech', 'LONG');
    await waitFor(() => expect(core.state('voice')).toMatchObject({ 'attribute.status': 'failed' }));
    expect([...running(machine.engines), ...running(machine.sound.played)]).not.toContain(true);
  });

  it('says when it could not speak, and speaks again afterwards', async () => {
    const machine = createMachine();
    const core = await startSpeaking(machine);
    await core.send('voice', 'speech', 'BROKEN');
    await waitFor(() => expect(core.state('voice')).toMatchObject({ 'attribute.status': 'failed', 'capability.speech': '' }));
    await core.send('voice', 'speech', 'Hello');
    await waitForSilence(core);
  });

  it('says when nobody could hear it, and which output failed', async () => {
    const machine = createMachine();
    machine.sound.broken.set('default', 'Device or resource busy');
    const core = await startSpeaking(machine);
    await core.send('voice', 'speech', 'LONG');
    await waitFor(() => expect(core.state('voice')).toMatchObject({ 'attribute.status': 'failed', 'sound.server:default': 'failed' }));
    expect(running(machine.engines)).toEqual([false]);
  });

  it('fails cleanly when the engine cannot be started', async () => {
    const machine = createMachine();
    const core = await startSpeaking(machine);
    machine.system.launch = () => spawn(join(machine.folder, 'gone'));
    await expect(core.send('voice', 'speech', 'Hello')).rejects.toMatchObject({ code: 'delivery_failed' });
    await waitFor(() => expect(core.state('voice')).toMatchObject({ 'attribute.status': 'failed' }));
    expect(machine.sound.played).toEqual([]);
  });

  it('is not set up without its files', async () => {
    const machine = createMachine();
    const core = await startSpeaking(machine);
    rmSync(machine.model);
    const { id } = core.server.integrations.listEntries()[0]!.record;
    const { status, error } = await core.server.integrations.reloadEntry(id);
    expect(status).toBe('failed');
    expect(error).toContain('fr_FR-test.onnx was not found');
  });

  it('never lets a text become phonemes or several lines', () => {
    expect(toSpokenText('[[a]] [[[b\r\nc\u0000d ')).toBe('[ [a]] [ [ [b c d');
    expect(toSpokenText('\n\t ')).toBe('');
  });
});
