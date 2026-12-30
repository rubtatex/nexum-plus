import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FlowResult, FormValues, IntegrationManifest } from '@nexumplus/sdk';
import { textsOf } from '@nexumplus/sdk/testing';
import { startTestCore } from '@nexumplus/core/testing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { describeVoice } from '../src/descriptor.ts';
import { toSpokenText } from '../src/engines.ts';
import { parseEntry } from '../src/entry.ts';
import { parseLanguages, parseOutputs } from '../src/flow.ts';
import type { System } from '../src/system.ts';
import { createVoices } from '../src/voices.ts';

const ROOT = new URL('../', import.meta.url);
const FAKE_PROGRAM = fileURLToPath(new URL('fake-program.mjs', import.meta.url));
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, ROOT), 'utf8')) as unknown;

interface LogLine {
  name: string;
  pid: number;
  args: string[];
  event: 'start' | 'read' | 'played';
  text?: string;
  size?: number;
  first?: number | null;
}

/** A machine that has these programs, which are all `fake-program.mjs`. */
function createMachine({ programs = ['aplay', 'piper', 'espeak-ng'], ...more }: { programs?: string[] } & Partial<System> = {}) {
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

  const launched: string[][] = [];
  const system: System = {
    platform: 'linux',
    directories: [bin],
    maxSpeakingMs: 60_000,
    launch: (program, args) => {
      launched.push([program, ...args]);
      return spawn(process.execPath, [FAKE_PROGRAM, program, folder, ...args], { shell: false, stdio: 'pipe' });
    },
    ...more,
  };
  const logFile = join(folder, 'log.jsonl');
  const readLog = () =>
    (existsSync(logFile) ? readFileSync(logFile, 'utf8') : '')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as LogLine);
  return { folder, bin, model, system, launched, readLog, piper: join(bin, 'piper') };
}

type Machine = ReturnType<typeof createMachine>;

/** The real server, around the integration with the programs of that machine. */
async function startCore({ folder, system }: Machine) {
  const integration = join(folder, 'integrations', 'voices');
  mkdirSync(join(integration, 'src'), { recursive: true });
  writeFileSync(join(integration, 'manifest.json'), JSON.stringify(readJson('manifest.json')));
  // The tests of this file run one after the other.
  writeFileSync(join(integration, 'src', 'index.ts'), 'export default globalThis.voicesUnderTest;\n');
  Object.assign(globalThis, { voicesUnderTest: createVoices(system) });
  const core = await startTestCore({ integrationsPath: join(folder, 'integrations') });
  let isClosed = false;
  const close = async () => {
    if (!isClosed) await core.close();
    isClosed = true;
  };
  onTestFinished(close);
  return { ...core, close };
}

const ENGINE_STEP = { name: 'Voice', engine: 'piper', output: 'default' };
const piperAnswers = ({ piper, model }: Machine): FormValues[] => [ENGINE_STEP, { program: piper, model }];

async function startSpeaking(machine: Machine, answers = piperAnswers(machine)) {
  const core = await startCore(machine);
  expect(await core.configure('voices', answers)).toMatchObject({ type: 'created', entry: { status: 'ready' } });
  expect(core.state('voice')).toMatchObject({ available: true, 'attribute.status': 'silent', 'capability.volume': 100 });
  const before = machine.readLog().length;
  machine.launched.length = 0;
  return { core, log: () => machine.readLog().slice(before) };
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const waitForSilence = (core: Awaited<ReturnType<typeof startCore>>) =>
  vi.waitFor(() => expect(core.state('voice')).toMatchObject({ 'attribute.status': 'silent', 'capability.speech': '' }), 5_000);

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
    await visit(createMachine({ programs: [] }), []);
    await visit(createMachine({ programs: ['aplay'] }), [{ ...ENGINE_STEP, engine: 'espeak' }]);
    await visit(machine, [{ ...ENGINE_STEP, engine: 'espeak' }]);
    for (const [program, voice] of [['/bin/sh', model], [piper, '/etc/passwd'], ['/nowhere/piper', model], [piper, '/nowhere/a.onnx']]) {
      await visit(machine, [ENGINE_STEP, { program: program!, model: voice! }]);
    }
    rmSync(`${model}.json`);
    await visit(machine, piperAnswers(machine));
    expect(steps).toHaveLength(9);

    const entry = parseEntry({ name: 'Voice', engine: 'espeak', language: 'fr', output: 'default' });
    const others = ['The engine could not speak with this voice', 'espeak-ng does not work on the server'];
    const texts = [...textsOf(readJson('manifest.json') as IntegrationManifest, describeVoice('id', entry), ...steps), ...others];
    // These come from the machine, as they are.
    const fromMachine = ['vc4-hdmi, MAI PCM', 'German', 'French (France)'];
    for (const language of ['fr', 'de']) {
      const translations = readJson(`translations/${language}.json`) as Record<string, string>;
      expect(texts.filter((text) => !fromMachine.includes(text) && !(text in translations)), language).toEqual([]);
    }
  }, 20_000);

  it('loads as it is on this machine', async () => {
    const core = await startTestCore({ integrationsPath: fileURLToPath(new URL('../', ROOT)) });
    onTestFinished(core.close);
    const view = await core.configure('voices');
    if (process.platform === 'linux') expect(['form', 'aborted']).toContain(view.type);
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
    expect(await codeOf(createMachine({ programs: ['piper'] }), [])).toBe('no_player');
    const espeak = [{ ...ENGINE_STEP, engine: 'espeak' }];
    expect(await codeOf(createMachine({ programs: ['aplay', 'piper'] }), espeak)).toEqual(['engine: not_found']);
    const machine = createMachine();
    const { bin, piper, model } = machine;
    const withPiper = (program: string, voice: string) => codeOf(machine, [ENGINE_STEP, { program, model: voice }]);
    expect(await withPiper(join(bin, '..', 'piper'), model)).toEqual(['program: not_found']);
    expect(await withPiper('piper', model)).toEqual(['program: not_found']);
    expect(await withPiper(piper, join(bin, 'other.onnx'))).toEqual(['model: not_found']);
    mkdirSync(join(bin, 'folder.onnx'));
    expect(await withPiper(piper, join(bin, 'folder.onnx'))).toEqual(['model: not_found']);
    expect(await withPiper(join(bin, 'espeak-ng'), model)).toEqual(['program: not_piper']);
    expect(machine.readLog()).toEqual([]);
  }, 20_000);

  it('tries the voice without playing it', async () => {
    const machine = createMachine();
    expect(await codeOf(machine, piperAnswers(machine))).toBe('created');
    expect(machine.readLog().map(({ name, event }) => `${name} ${event}`)).toEqual(['piper start', 'piper read']);
  });

  it('refuses a voice that makes no sound', async () => {
    const machine = createMachine();
    const silent = { ...machine.system, launch: (program: string, args: readonly string[]) =>
      program.endsWith('piper') ? spawn(process.execPath, ['-e', '']) : machine.system.launch(program, args) };
    expect(await codeOf({ ...machine, system: silent }, piperAnswers(machine))).toEqual(['undefined: failed']);
  });

  it('reads what the programs list', () => {
    expect(parseOutputs('default\n    Default\nplughw:CARD=b1,DEV=0\n    bcm2835\nplughw:CARD=x;rm\n    Bad\n')).toEqual([
      { value: 'plughw:CARD=b1,DEV=0', label: 'bcm2835' },
    ]);
    expect(parseLanguages(' 2  en-gb           --/M      English_(Great_Britain) gmw/en (en 2)\n 5  -x  --/M  Bad  x\n')).toEqual([
      { value: 'en-gb', label: 'English (Great Britain)' },
    ]);
  });

  it('never keeps a program of another name', () => {
    const data = { name: 'Voice', engine: 'piper', program: '/usr/bin/piper', model: '/v/a.onnx', output: 'default' };
    expect(parseEntry(data)).toMatchObject({ volume: 100, rate: 100, voice: { program: '/usr/bin/piper' } });
    for (const wrong of [{ program: '/bin/sh' }, { model: '/v/--help' }, { output: '-Dx' }, { engine: 'sh' }]) {
      expect(() => parseEntry({ ...data, ...wrong })).toThrow();
    }
  });
});

describe('A voice', () => {
  it('gets the text on its standard input only, whatever it contains', async () => {
    const machine = createMachine();
    const { core, log } = await startSpeaking(machine);
    const text = `--help "; rm -rf / #' $(reboot) \`id\` && | > %PATH% \\ é 日本 ) (SayText "x")`;
    expect(await core.send('voice', 'speech', `${text}\nsecond line`)).toMatchObject({ delivery: 'sent' });
    await vi.waitFor(() => expect(log().some(({ event }) => event === 'played')).toBe(true), 5_000);
    await waitForSilence(core);
    expect(log().filter(({ event }) => event === 'read').map((line) => line.text)).toEqual([`${text} second line\n`]);
    expect(log().find(({ event }) => event === 'played')).toMatchObject({ size: 2_000, first: 1_000 });
    expect(machine.launched).toEqual([
      [join(machine.bin, 'aplay'), '-q', '-D', 'default', '-t', 'raw', '-f', 'S16_LE', '-c', '1', '-r', '16000', '-'],
      [machine.piper, '--model', machine.model, '--output-raw', '--length-scale', '1.000'],
    ]);
  });

  it('follows the volume and the speed, and keeps them', async () => {
    const machine = createMachine();
    const { core, log } = await startSpeaking(machine);
    await core.send('voice', 'volume', 50);
    await core.send('voice', 'rate', 200);
    await core.send('voice', 'speech', 'Hello');
    await vi.waitFor(() => expect(log().find(({ event }) => event === 'played')).toMatchObject({ size: 2_000, first: 500 }), 5_000);
    expect(machine.launched[1]).toContain('0.500');
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    const { record } = core.server.integrations.listEntries()[0]!;
    expect(record.data).toMatchObject({ volume: 50, rate: 200 });
    await core.server.integrations.reloadEntry(record.id);
    expect(core.state('voice')).toMatchObject({ 'capability.volume': 50, 'capability.rate': 200 });
  });

  it('speaks with eSpeak NG', async () => {
    const machine = createMachine();
    const { core, log } = await startSpeaking(machine, [
      { ...ENGINE_STEP, engine: 'espeak', output: 'plughw:CARD=vc4hdmi,DEV=0' },
      { language: 'fr-fr' },
    ]);
    await core.send('voice', 'volume', 40);
    await core.send('voice', 'speech', 'Bonjour');
    await vi.waitFor(() => expect(log().some(({ event }) => event === 'played')).toBe(true), 5_000);
    expect(machine.launched).toEqual([
      [join(machine.bin, 'aplay'), '-q', '-D', 'plughw:CARD=vc4hdmi,DEV=0', '-t', 'wav', '-'],
      [join(machine.bin, 'espeak-ng'), '-v', 'fr-fr', '-a', '40', '-s', '175', '-b', '1', '--stdin', '--stdout'],
    ]);
  });

  it('is silenced by the general stop, which only ends its own programs', async () => {
    const machine = createMachine();
    const { core, log } = await startSpeaking(machine);
    const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    onTestFinished(() => void bystander.kill());
    await core.send('voice', 'speech', 'LONG');
    await vi.waitFor(() => expect(log().filter(({ event }) => event === 'start')).toHaveLength(2), 5_000);
    expect(core.state('voice')).toMatchObject({ 'attribute.status': 'speaking', 'capability.speech': 'LONG' });
    const pids = log().filter(({ event }) => event === 'start').map(({ pid }) => pid);
    expect(pids.every(isAlive)).toBe(true);

    expect((await core.stop()).devices).toEqual([{ id: 'voice', outcome: 'confirmed', kept: [] }]);
    expect(pids.some(isAlive)).toBe(false);
    expect(isAlive(bystander.pid!)).toBe(true);
    expect(core.state('voice')).toMatchObject({ 'attribute.status': 'silent', 'capability.speech': '' });
    await expect(core.send('voice', 'speech', 'Hello')).rejects.toMatchObject({ code: 'general_stop_active' });
  });

  it('says the latest text, and stops when asked or closed', async () => {
    const machine = createMachine();
    const { core, log } = await startSpeaking(machine);
    const pidsOf = () => log().filter(({ event }) => event === 'start').map(({ pid }) => pid);
    await core.send('voice', 'speech', 'LONG one');
    await vi.waitFor(() => expect(pidsOf()).toHaveLength(2), 5_000);
    await core.send('voice', 'speech', 'LONG two');
    await vi.waitFor(() => expect(pidsOf()).toHaveLength(4), 5_000);
    expect(pidsOf().map(isAlive)).toEqual([false, false, true, true]);
    expect(core.state('voice')).toMatchObject({ 'attribute.status': 'speaking', 'capability.speech': 'LONG two' });

    await core.send('voice', 'stop_speaking');
    expect(pidsOf().some(isAlive)).toBe(false);
    await waitForSilence(core);

    await core.send('voice', 'speech', 'LONG three');
    await vi.waitFor(() => expect(pidsOf()).toHaveLength(6), 5_000);
    await core.close();
    expect(pidsOf().some(isAlive)).toBe(false);
  });

  it('is bounded in length and in time', async () => {
    const machine = createMachine({ maxSpeakingMs: 700 });
    const { core, log } = await startSpeaking(machine);
    await expect(core.send('voice', 'speech', 'a'.repeat(501))).rejects.toMatchObject({ code: 'value_out_of_range' });
    expect(machine.launched).toEqual([]);
    await core.send('voice', 'speech', 'LONG');
    await vi.waitFor(() => expect(core.state('voice')).toMatchObject({ 'attribute.status': 'failed' }), 5_000);
    expect(log().map(({ pid }) => pid).some(isAlive)).toBe(false);
  });

  it('says when it could not speak, and speaks again afterwards', async () => {
    const machine = createMachine();
    const { core } = await startSpeaking(machine);
    await core.send('voice', 'speech', 'BROKEN');
    await vi.waitFor(() => expect(core.state('voice')).toMatchObject({ 'attribute.status': 'failed', 'capability.speech': '' }), 5_000);
    await core.send('voice', 'speech', 'Hello');
    await waitForSilence(core);
  });

  it('fails cleanly when the engine cannot be started', async () => {
    const machine = createMachine();
    const { launch } = machine.system;
    let isGone = false;
    machine.system.launch = (program, args) =>
      isGone && program === machine.piper ? spawn(join(machine.folder, 'gone')) : launch(program, args);
    const { core, log } = await startSpeaking(machine);
    isGone = true;
    await expect(core.send('voice', 'speech', 'Hello')).rejects.toMatchObject({ code: 'delivery_failed' });
    await vi.waitFor(() => expect(core.state('voice')).toMatchObject({ 'attribute.status': 'failed' }), 5_000);
    expect(log().map(({ pid }) => pid).some(isAlive)).toBe(false);
  });

  it('is not set up without its files', async () => {
    const machine = createMachine();
    const { core } = await startSpeaking(machine);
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
