import type { Capability } from '@nexumplus/sdk';
import { onTestFinished, describe, expect, it, vi } from 'vitest';
import { DESCRIPTOR, FakeBox, LEVEL, startWithBoxes } from './fake-integration.ts';

const OTHER: Capability = { ...LEVEL, key: 'other', name: 'Other', limits: { max: 100 } };
const USES = `uses:
  drives: [fake_box.level, fake_box.light]
  attributes: [fake_box.battery]
`;

/** With the real process: these tests are about it. */
async function setUp() {
  const box = new FakeBox({ capabilities: [...DESCRIPTOR.capabilities!, OTHER] });
  const { send, server, command } = await startWithBoxes([box]);
  box.handle.setAvailable({ attributes: { battery: 50 }, capabilities: { level: 0, light: false, other: 0 } });
  box.sent.length = 0;
  const look = () => server.automations.stateOf('auto');
  const lines = () => server.automations.logOf('auto').filter(({ code }) => code === 'script').map(({ text }) => text);
  const save = async (source: string, uses = USES) => {
    const text = `${uses}script: |\n${source.split('\n').map((line) => `  ${line}`).join('\n')}\n`;
    const response = await send('POST', '/automations', { name: 'Auto', text });
    if (response.status !== 201) throw new Error(JSON.stringify(response.body));
  };
  const run = async (source: string, uses = USES) => {
    await save(source, uses);
    expect((await send('POST', '/automations/auto/start', {})).status).toBe(200);
  };
  const end = () => vi.waitFor(() => expect(look().running).toBe(false), { timeout: 15_000 });
  onTestFinished(() => server.automations.shutDown());
  return { box, send, server, command, look, lines, run, end, sent: () => box.sent.map(({ capability, value }) => [capability, value]) };
}

describe('a script', { timeout: 30_000 }, () => {
  it('drives, reads, waits and logs, and shows it', async () => {
    const { run, end, look, lines, sent, box } = await setUp();
    await run(`log('battery ' + await attribute('fake_box.battery'));
const { applied } = await set('fake_box.level', 95);
log('got ' + applied);
announce('Light on');
await wait('700ms', { note: 'Rest' });
await set('fake_box.light', true);
const met = await waitUntil({ attribute: 'fake_box.battery', below: 20 }, { atMost: '10s' });
log('met ' + met + ' ' + await waitUntil({ attribute: 'fake_box.battery', above: 90 }, { atMost: 200 }));`);
    await vi.waitFor(() => expect(look()['lane.1.now.kind']).toBe('wait'), { timeout: 10_000, interval: 10 });
    expect(look()).toMatchObject({ 'lane.1.now.durationMs': 700, 'lane.1.now.note': 'Rest', 'lane.1.next.kind': 'announced', 'lane.1.next.note': 'Light on' });
    await vi.waitFor(() => expect(look()['lane.1.now.kind']).toBe('wait_until'), { timeout: 5_000, interval: 10 });
    box.handle.report({ attributes: { battery: 10 } });
    await end();
    expect(look()).toMatchObject({ result: 'completed' });
    expect(lines()).toEqual(['battery 50', 'got 80', 'met true false']);
    expect(sent()).toEqual([['level', 80], ['light', true]]);
  });

  it('shows what it draws, and uses it', async () => {
    const { run, end, look, lines } = await setUp();
    await run(`const pause = random('300ms', '900ms');
log(pause);
await wait(pause);`);
    await vi.waitFor(() => expect(look()['lane.1.now.kind']).toBe('wait'), { timeout: 10_000, interval: 10 });
    expect(look().drawn).toBe(lines()[0]);
    expect(look()['lane.1.now.durationMs']).toBe(Number(lines()[0]));
    await end();
  });

  it('touches nothing it did not declare', async () => {
    const { run, end, lines, sent } = await setUp();
    await run(`const tries = [
  () => set('fake_box.other', 5),
  () => capability('fake_box.other'),
  () => attribute('fake_box.none'),
  () => isAvailable('other_box'),
  () => waitUntil({ capability: 'fake_box.other', above: 1 }),
  () => waitUntil({ any: [{ device: 'other_box', is: 'available' }] }),
  () => set('fake_box.level', 5, { colour: 'red' }),
  () => set('fake_box.level', 500),
  () => set({ toString: () => 'fake_box.level' }, 5),
  () => wait('1ms'),
  () => wait('soon'),
];
for (const attempt of tries) {
  try { await attempt(); log('done'); } catch (error) { log(error.code + ' ' + (error instanceof Error)); }
}`);
    await end();
    expect(lines()).toEqual([
      ...Array<string>(6).fill('not_declared true'),
      'invalid_call true',
      'value_out_of_range true',
      'invalid_call true',
      'invalid_call true',
      'invalid_call true',
    ]);
    expect(sent()).toEqual([]);
  });

  it('that fails tells where, and what it drove goes back', async () => {
    const { run, end, look, sent } = await setUp();
    await run(`await set('fake_box.level', 20);
const nothing = null;
nothing.x = 1;`);
    await end();
    // Three lines of "uses", then "script: |".
    expect(look()).toMatchObject({ result: 'failed', errorCode: 'script_failed', errorPlace: 'line 7' });
    await vi.waitFor(() => expect(sent()).toEqual([['level', 20], ['level', 0]]));
  });

  it('is told what was taken from it, and goes on', async () => {
    const { run, look, command, sent, send } = await setUp();
    await run(`for (;;) { await set('fake_box.level', 20); await set('fake_box.light', true); await wait('200ms'); }`);
    await vi.waitFor(() => expect(sent()).toContainEqual(['light', true]), { timeout: 10_000 });
    await command(7);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(sent().findLast(([key]) => key === 'level')).toEqual(['level', 7]);
    expect(look()).toMatchObject({ running: true, 'taken.fake_box.level.kind': 'user' });
    await send('POST', '/automations/auto/stop');
    await vi.waitFor(() => expect(sent().at(-1)).toEqual(['light', false]));
    expect(sent().filter(([key, value]) => key === 'level' && value === 0)).toEqual([]);
  });

  it.each([
    ['an endless loop', 'await set("fake_box.level", 20); for (;;);', 'script_unresponsive'],
    ['an endless chain of promises', 'await set("fake_box.level", 20); for (;;) await null;', 'script_unresponsive'],
    ['more memory than it may have', 'await set("fake_box.level", 20); const all = []; for (;;) all.push({ a: [1, 2, 3], b: String(all.length) });', 'script_out_of_memory'],
    ['too much at once', 'for (let i = 0; i < 100; i += 1) log(i);', 'too_many_calls'],
  ])('with %s is ended, and what it drove goes back', async (_what, source, code) => {
    const { run, end, look, sent } = await setUp();
    await run(source);
    await end();
    expect(look()).toMatchObject({ result: 'failed', errorCode: code });
    if (sent().length > 0) await vi.waitFor(() => expect(sent()).toEqual([['level', 20], ['level', 0]]));
  });

  it('that never ends holds back neither a stop nor the general stop', async () => {
    const { run, look, send, sent } = await setUp();
    await run('await set("fake_box.level", 20); for (;;);');
    await vi.waitFor(() => expect(sent()).toEqual([['level', 20]]), { timeout: 10_000 });
    const before = performance.now();
    await send('POST', '/safety/stop');
    expect(performance.now() - before).toBeLessThan(500);
    expect(look()).toMatchObject({ running: false, result: 'general_stop' });
    expect(sent()).toContainEqual(['level', 0]);
    await send('POST', '/safety/release');
    await send('POST', '/automations/auto/start', {});
    await vi.waitFor(() => expect(sent().at(-1)).toEqual(['level', 20]), { timeout: 10_000 });
    await send('POST', '/automations/auto/stop');
    expect(look()).toMatchObject({ result: 'stopped' });
  });

  it('has nothing but the language and the functions given', async () => {
    const { run, end, lines, look } = await setUp();
    await run(`const seen = (name, work) => { try { const value = work(); log(name + ': ' + (value === undefined ? 'nothing' : 'GOT ' + typeof value)); } catch (error) { log(name + ': ' + error.name + (error instanceof Error ? '' : ' FROM OUTSIDE')); } };
const outer = set.constructor;
await 0;
seen('process', () => globalThis.process);
seen('require', () => globalThis.require);
seen('module', () => globalThis.module);
seen('fetch', () => globalThis.fetch);
seen('timers', () => globalThis.setTimeout);
seen('buffer', () => globalThis.Buffer ?? globalThis.SharedArrayBuffer);
seen('wasm', () => globalThis.WebAssembly);
await wait('300ms');
seen('eval', () => eval('1'));
seen('Function', () => Function('return process')());
seen('constructor', () => outer('return process')());
seen('async constructor', () => (async () => {}).constructor('return process')());
seen('generator', () => (function* () {}).constructor('return process')());
seen('promise', () => wait('100ms').constructor.constructor('return process')());
seen('caller', () => (function f() { return f.caller; })());
seen('stack', () => { Error.prepareStackTrace = (_, frames) => frames; return new Error().stack[0].getThis(); });
await wait('300ms');
try { await set('fake_box.level', 'x'); } catch (error) { seen('error', () => error.constructor.constructor('return process')()); }
seen('Math.random', () => Math.random());`);
    await end();
    expect(look()).toMatchObject({ result: 'completed' });
    expect(lines()).toEqual([
      'process: nothing',
      'require: nothing',
      'module: nothing',
      'fetch: nothing',
      'timers: nothing',
      'buffer: nothing',
      'wasm: nothing',
      'eval: EvalError',
      'Function: EvalError',
      'constructor: EvalError',
      'async constructor: EvalError',
      'generator: EvalError',
      'promise: EvalError',
      'caller: TypeError',
      'stack: TypeError',
      'error: EvalError',
      'Math.random: Error',
    ]);
  });

  it('cannot be saved with an import, nor by whoever may not drive what it declares', async () => {
    const { send } = await setUp();
    const check = async (text: string) => (await send('POST', '/automation-check', { text })).body as object;
    expect(await check(`${USES}script: |\n  const fs = await import('node:fs');\n`)).toMatchObject({ valid: false, problems: [{ code: 'script_import', line: 5 }] });
    expect(await check(`${USES}script: |\n  import fs from 'node:fs';\n`)).toMatchObject({ valid: false, problems: [{ code: 'script_syntax', line: 5 }] });
    expect(await check('uses: { drives: [fake_box.none] }\nscript: log(1)\n')).toMatchObject({ valid: false, problems: [{ code: 'unknown_capability', path: '/uses/drives/0' }] });
    expect(await check(`${USES}script: |\n  log(1)\n`)).toMatchObject({ valid: true, drives: [{ capability: 'level', leavesSafe: true }, { capability: 'light' }] });
  });

  it('is one of a few at most', async () => {
    const { send } = await setUp();
    for (const name of ['a', 'b', 'c', 'd', 'e']) await send('POST', '/automations', { name, text: `uses: {}\nscript: await wait('1h')\n` });
    const statuses = [];
    for (const name of ['a', 'b', 'c', 'd', 'e']) statuses.push((await send('POST', `/automations/${name}/start`, {})).body.error?.code ?? 'started');
    expect(statuses).toEqual(['started', 'started', 'started', 'started', 'too_many_scripts']);
  });
});
