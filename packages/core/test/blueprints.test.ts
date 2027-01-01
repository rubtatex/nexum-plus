import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { AutomationDetails, BlueprintChanges, BlueprintDetails, Problem } from '../src/api/types.ts';
import { readBlueprint } from '../src/automations/text.ts';
import { parsePlace } from '../src/blueprints/address.ts';
import { expand } from '../src/blueprints/expand.ts';
import { toLocalGitHub } from '../src/store/github.ts';
import { VERSION } from '../src/version.ts';
import { describeBox } from '../../../integrations/virtual/src/descriptors.ts';
import { startFakeGitHub } from './fake-github.ts';
import { DESCRIPTOR, FakeBox, startWithBoxes } from './fake-integration.ts';
import { browser, signInAs, withToken } from './helpers.ts';

const EXAMPLES = join(import.meta.dirname, '../../../docs/blueprints');
const example = (name: string) => readFileSync(join(EXAMPLES, name), 'utf8');
const WAVES = example('evening-waves.yaml');
const BLINK = example('blinking-light.yaml');
const CLOSE = `blueprint:
  name: Close
  kind: automation
  inputs:
    lock: { name: Lock, type: capability, kind: toggle }
    at: { name: At, type: time, default: "22:00" }
triggers: [{ time: !input at }]
actions: [{ set: !input lock, to: true }]
`;

const codesOf = (text: string) => readBlueprint(text).problems.map(({ code, path, line }) => [code, path, line]);
/** With the inputs `one` of a type, and the rules given. */
const withInput = (input: string, rules: string, kind = 'automation') => `blueprint: { name: B, kind: ${kind}, inputs: { one: { name: One, ${input} } } }\n${rules}`;

afterEach(() => vi.useRealTimers());

async function setUp({ github }: { github?: string } = {}) {
  const box = new FakeBox({
    ...DESCRIPTOR,
    capabilities: describeBox('x', { name: 'Box', channels: 2, lock: true })
      .capabilities!.concat({ key: 'by_hand', name: 'By hand', kind: 'action', role: 'other', sensitivity: 'none', safeValue: null, isPersonOnly: true }),
    attributes: [{ key: 'battery', name: 'Battery', role: 'battery', kind: 'number', unit: '%' }],
  });
  box.play = async () => 'confirmed';
  const folder = mkdtempSync(join(tmpdir(), 'nexum-blueprints-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const started = await startWithBoxes([box], github === undefined ? {} : { store: { path: folder, github: toLocalGitHub(github), index: 'a/b/c/index.json' } });
  box.handle.setAvailable({ attributes: { battery: 50 }, capabilities: { channel_a: 0, channel_b: 0, light: false, lock: false, frequency: 50 } });
  box.sent.length = 0;
  const { send } = started;
  const add = async (text: string) => {
    const response = await send('POST', '/blueprints', { text });
    if (response.status !== 201) throw new Error(JSON.stringify(response.body));
    return response.body as BlueprintDetails;
  };
  const make = async (text: string, name = 'Auto') => {
    const response = await send('POST', '/automations', { name, text });
    if (response.status !== 201) throw new Error(JSON.stringify(response.body));
    return response.body as AutomationDetails;
  };
  const read = async (id = 'auto') => (await send('GET', `/automations/${id}`)).body as AutomationDetails;
  return { ...started, box, add, make, read, sent: () => box.sent.map(({ capability, value }) => [capability, value]) };
}

const codes = (problems: Problem[] | null) => (problems ?? []).map(({ code, path, line }) => [code, path, line]);

describe('the text of a blueprint', () => {
  it('of the examples is right', () => {
    for (const text of [WAVES, BLINK]) expect(readBlueprint(text)).toMatchObject({ problems: [], head: { author: 'Nexum+' } });
    expect(readBlueprint(WAVES).head?.inputs[0]).toEqual({ key: 'channel', name: 'Channel', type: 'capability', kinds: ['level'], unit: '%', drives: true });
  });

  it('takes every type of input where it goes', () => {
    const text = `blueprint:
  name: All
  kind: automation
  inputs:
    box: { name: A, type: device, integration: virtual, has: level }
    level: { name: B, type: capability, kind: [level, position] }
    battery: { name: C, type: attribute, kind: number, unit: "%" }
    other: { name: D, type: automation }
    low: { name: E, type: number, min: 0, max: 50, step: 5, default: 10 }
    long: { name: F, type: duration, min: 1s, max: 1m }
    when: { name: G, type: time }
    word: { name: H, type: text, max_length: 40 }
    loop: { name: I, type: boolean, default: true }
    shape: { name: J, type: choice, options: [linear, { value: step, label: In steps }] }
triggers:
  - { time: !input when }
  - { button: !input word }
  - { device: !input box, becomes: available }
  - { attribute: !input battery, below: !input low }
  - { automation: !input other, ends: any }
actions:
  - set: !input level
    to: { between: [!input low, 60] }
    over: !input long
  - play: !input level
    points: [{ at: 0s, value: 0 }, { at: 1s, value: !input low }]
    loop: !input loop
    interpolation: !input shape
    for: !input long
  - start_automation: !input other
`;
    expect(codesOf(text)).toEqual([]);
  });

  it.each([
    ['nothing of itself', 'actions: [{ wait: 1s }]', [['missing_key', '', 1]]],
    ['a script', "blueprint: { name: B, kind: automation }\nuses: {}\nscript: 'x'", [['blueprint_script', '/script', 3], ['blueprint_script', '/uses', 2], ['missing_key', '', 1]]],
    ['the word of a person', 'blueprint: { name: B, kind: automation }\nallow_critical_unattended: true\nactions: [{ wait: 1s }]', [['blueprint_acknowledges', '/allow_critical_unattended', 2]]],
    ['another blueprint', 'blueprint: { name: B, kind: automation }\nactions:\n  - blueprint: other', [['nested_blueprint', '/actions/0/blueprint', 3]]],
    ['an unknown key', 'blueprint: { name: B, kind: actions, version: 2 }\nactions: [{ wait: 1s }]', [['unknown_key', '/blueprint/version', 1]]],
    ['triggers in a block of actions', 'blueprint: { name: B, kind: actions }\ntriggers: [{ time: "10:00" }]\nactions: [{ wait: 1s }]', [['unknown_key', '/triggers', 2]]],
    ['an unknown input', 'blueprint: { name: B, kind: actions }\nactions:\n  - wait: !input pause', [['unknown_input', '/actions/0/wait', 3]]],
    ['an unused input', withInput('type: time', 'actions: [{ wait: 1s }]'), [['unused_input', '/blueprint/inputs/one', 1]]],
    ['an input of the wrong type', withInput('type: time', 'actions:\n  - wait: !input one'), [['input_mismatch', '/actions/0/wait', 3]]],
    ['a choice that does not go there', withInput('type: choice, options: [1s, never]', 'actions:\n  - wait: !input one'), [['input_mismatch', '/actions/0/wait', 3]]],
    ['a default that is out of bounds', withInput('type: number, max: 5, default: 9', 'actions: [{ repeat: !input one, actions: [{ wait: 1s }] }]'), [['value_out_of_range', '/blueprint/inputs/one/default', 1]]],
    ['a device chosen for everyone', withInput('type: capability, default: box.level', 'actions: [{ end_pattern: !input one }]'), [['unknown_key', '/blueprint/inputs/one/default', 1]]],
    ['a device of its own', 'blueprint: { name: B, kind: actions }\nactions:\n  - end_pattern: box.level', [['fixed_reference', '/actions/0/end_pattern', 3]]],
    ['an automation of its own', 'blueprint: { name: B, kind: actions }\nactions:\n  - start_automation: other', [['fixed_reference', '/actions/0/start_automation', 3]]],
    ['another tag', 'blueprint: { name: B, kind: actions }\nactions:\n  - wait: !secret x', [['yaml_syntax', '', 3]]],
  ])('is refused with %s', (_what, text, expected) => {
    expect(codesOf(text)).toEqual(expected);
  });

  it('may have fifty inputs, and no more', () => {
    const inputs = (count: number) => Array.from({ length: count }, (_, index) => `i${index}: { name: I, type: time }`).join(', ');
    const text = (count: number) => `blueprint: { name: B, kind: actions, inputs: { ${inputs(count)} } }\nactions: [{ wait: 1s }]`;
    expect(new Set(codesOf(text(50)).map(([code]) => code))).toEqual(new Set(['unused_input']));
    expect(codesOf(text(51))[0]).toEqual(['too_many', '/blueprint/inputs', 1]);
  });

  it('is no automation: its tag means nothing there', async () => {
    const { send } = await setUp();
    expect((await send('POST', '/automations', { name: 'A', text: BLINK })).body.error.problems[0]).toMatchObject({ code: 'yaml_syntax' });
  });
});

describe('many uses of a blueprint', () => {
  it('stay as small as what someone could write', () => {
    const many = readBlueprint(`blueprint: { name: B, kind: actions }\nactions:\n${'  - wait: 1s\n'.repeat(300)}`);
    const found = expand({ actions: Array.from({ length: 400 }, () => ({ blueprint: 'b' })) }, () => many);
    expect(found.content).toBeUndefined();
    expect(found.findings[0]).toMatchObject({ code: 'too_many', path: '/actions/1' });
    const long = readBlueprint(`blueprint: { name: B, kind: actions }\nactions: [{ wait: 1s, note: ${'x'.repeat(90)} }${`, { wait: 1s, note: ${'x'.repeat(90)} }`.repeat(9)}]`);
    expect(expand({ actions: Array.from({ length: 49 }, () => ({ blueprint: 'b' })) }, () => long).content).toBeDefined();
  });
});

describe('an automation made from a blueprint', () => {
  it('keeps the link and what was filled in, and does what the blueprint says', async () => {
    const { add, make, send, sent } = await setUp();
    await add(WAVES);
    const made = await make('blueprint: evening_waves\nwith: { channel: fake_box.channel_a, highest: 30, waves: 1 }');
    expect(made).toMatchObject({
      kind: 'rules',
      blueprint: 'evening_waves',
      triggers: 1,
      startLabel: 'Make waves',
      problems: [],
      content: { blueprint: 'evening_waves', with: { channel: 'fake_box.channel_a', highest: 30, waves: 1 } },
      drives: [{ device: 'fake_box', capability: 'channel_a' }],
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
    expect((await send('POST', '/automations/auto/start', {})).status).toBe(200);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(sent().at(-1)).toEqual(['channel_a', 30]);
  });

  it('is told what is wrong at the input it comes from', async () => {
    const { add, send } = await setUp();
    await add(WAVES);
    await add(BLINK);
    const check = async (text: string) => codes((await send('POST', '/automation-check', { text })).body.problems);
    const line = 'blueprint: evening_waves\nwith:\n  channel: ';
    expect(await check('blueprint: evening_waves')).toEqual([['missing_input', '/with/channel', 1]]);
    expect(await check(`${line}fake_box.channel_a\n  speed: 3`)).toEqual([['unknown_input', '/with/speed', 4]]);
    expect(await check(`${line}fake_box.channel_a\n  highest: 90`)).toEqual([['value_out_of_range', '/with/highest', 4]]);
    expect(await check(`${line}fake_box.nothing`)).toEqual([['unknown_capability', '/with/channel', 3]]);
    // A toggle, where a level was asked.
    expect((await check(`${line}fake_box.light`))[0]).toEqual(['input_mismatch', '/with/channel', 3]);
    expect(await check('blueprint: nothing')).toEqual([['unknown_blueprint', '/blueprint', 1]]);
    expect(await check('blueprint: blinking_light')).toEqual([['wrong_blueprint_kind', '/blueprint', 1]]);
    expect(await check('actions:\n  - blueprint: evening_waves')).toEqual([['wrong_blueprint_kind', '/actions/0/blueprint', 2]]);
  });

  it('has no more rights than whoever made it', async () => {
    const { add, send, server } = await setUp();
    await add(BLINK);
    await add(WAVES);
    const { cookie, id } = await signInAs(server, 'controller');
    await server.accounts.updateUser('system', id, { restrictions: { maxSensitivity: 'low' } });
    const low = browser(server, cookie);
    const refused = await low('POST', '/automations', { name: 'A', text: 'blueprint: evening_waves\nwith:\n  channel: fake_box.channel_a' });
    expect(refused).toMatchObject({ status: 400, body: { error: { problems: [{ code: 'sensitivity_too_high', path: '/with/channel', line: 3 }] } } });
    // One of someone else becomes theirs with a new version, and no longer starts.
    await send('POST', '/automations', { name: 'Auto', text: 'blueprint: evening_waves\nwith: { channel: fake_box.channel_a }' });
    const { body } = await low('POST', '/blueprints/evening_waves/compare', { text: `${WAVES}\n# 2` });
    expect(body.automations).toMatchObject([{ changesOwner: true, valid: false, problems: [{ code: 'sensitivity_too_high' }] }]);
    await low('PUT', '/blueprints/evening_waves', { revision: body.revision, text: `${WAVES}\n# 2` });
    expect((await send('POST', '/automations/auto/start', {})).body.error.code).toBe('invalid_automation');
  });

  it('cannot do what only a person may', async () => {
    const { add, send } = await setUp();
    await add('blueprint: { name: Press, kind: automation, inputs: { what: { name: W, type: capability } } }\nactions: [{ act: !input what }]');
    const { body } = await send('POST', '/automation-check', { text: 'blueprint: press\nwith: { what: fake_box.by_hand }' });
    expect(body.problems).toMatchObject([{ code: 'person_only', path: '/with/what' }]);
  });
});

describe('something critical', () => {
  const LINK = 'blueprint: close\nwith: { lock: fake_box.lock }';

  it('must be accepted by name by whoever uses the blueprint', async () => {
    const { add, make, send } = await setUp();
    await add(CLOSE);
    const { body } = await send('POST', '/automation-check', { text: LINK });
    expect(body).toMatchObject({ valid: false, problems: [{ code: 'critical_unattended' }], drives: [{ capability: 'lock', critical: true, leavesSafe: true }] });
    const all = await send('POST', '/automation-check', { text: `${LINK}\nallow_critical_unattended: true` });
    expect(all.body.problems[0]).toMatchObject({ code: 'accept_by_name', line: 3 });
    const other = await send('POST', '/automation-check', { text: `${LINK}\nallow_critical_unattended: [fake_box.light]` });
    expect(other.body.problems[0]).toMatchObject({ code: 'critical_unattended' });
    expect((await make(`${LINK}\nallow_critical_unattended: [fake_box.lock]`)).problems).toEqual([]);
  });

  it('that a new version brings waits for someone to accept it', async () => {
    const { add, make, read, send } = await setUp();
    const first = `blueprint:
  name: Door
  kind: actions
  inputs:
    door: { name: Door, type: capability }
    light: { name: Light, type: capability }
actions:
  - wait_until: { capability: !input door, is: false }
  - set: !input light
    to: true
`;
    const { revision } = await add(first);
    const use = 'actions: [{ blueprint: door, with: { door: fake_box.lock, light: fake_box.light } }]';
    const all = await send('POST', '/automation-check', { text: `allow_critical_unattended: true\n${use}` });
    expect(all.body.problems).toMatchObject([{ code: 'accept_by_name', line: 1 }]);
    await make(`triggers: [{ time: "10:00" }]\n${use}`);
    expect((await read()).startRefusal).toBeNull();
    await send('PUT', '/blueprints/door', { revision, text: `${first}  - { set: !input door, to: true }\n` });
    const after = await read();
    expect(after.startRefusal).toBe('invalid_automation');
    expect(after.problems).toMatchObject([{ code: 'critical_unattended', message: expect.stringContaining('fake_box.lock') }]);
  });

  it('is not started by another automation unless it was accepted', async () => {
    const { add, make, send, server, sent } = await setUp();
    await add(CLOSE.replace('triggers: [{ time: !input at }]', 'conditions: [{ after: !input at }]'));
    await make(LINK, 'Lock');
    await make('actions: [{ start_automation: lock }]');
    expect((await send('POST', '/automations/auto/start', {})).status).toBe(200);
    await vi.waitFor(() => expect(server.automations.stateOf('auto')).toMatchObject({ result: 'completed' }));
    expect(server.automations.logOf('auto').map(({ code }) => code)).toContain('critical_unattended');
    expect(sent()).toEqual([]);
  });
});

describe('a blueprint of actions', () => {
  it('takes its place among others, and what fails is told at that action', async () => {
    const { add, make, send, sent, server } = await setUp();
    await add(BLINK);
    const made = await make('actions:\n  - set: fake_box.channel_b\n    to: 5\n  - repeat: 1\n    actions:\n      - blueprint: blinking_light\n        with: { light: fake_box.light, times: 1, pause: 200ms }\n  - set: fake_box.channel_b\n    to: 7');
    expect(made).toMatchObject({ blueprint: null, drives: [{ capability: 'channel_b' }, { capability: 'light' }] });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
    await send('POST', '/automations/auto/start', {});
    await vi.advanceTimersByTimeAsync(100);
    expect(server.automations.stateOf('auto')).toMatchObject({ 'lane.1.now.kind': 'wait', 'lane.1.now.path': '/actions/1/actions/0' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent()).toEqual([['channel_b', 5], ['light', true], ['light', false], ['channel_b', 7]]);
  });
});

describe('a new version', () => {
  it('is a save of everything that uses it, by whoever takes it', async () => {
    const { add, make, read, send, server } = await setUp();
    const { revision } = await add(WAVES);
    const made = await make('blueprint: evening_waves\nwith: { channel: fake_box.channel_a }');
    await make('actions: [{ wait: 1s }]', 'Apart');
    const other = browser(server, (await signInAs(server, 'controller')).cookie);
    await send('POST', '/automations/auto/start', {});
    expect((await read()).running).toBe(true);

    const text = WAVES.replace('button: Make waves', 'button: Go');
    const { body } = await other('POST', '/blueprints/evening_waves/compare', { text });
    expect(body as BlueprintChanges).toMatchObject({
      same: false,
      valid: true,
      inputs: { added: [], removed: [], changed: [] },
      automations: [{ id: 'auto', running: true, changesOwner: true, valid: true }],
    });
    expect((await read()).running).toBe(true);

    expect((await other('PUT', '/blueprints/evening_waves', { revision: 'old', text })).status).toBe(409);
    expect((await other('PUT', '/blueprints/evening_waves', { revision, text })).status).toBe(200);
    const after = await read();
    expect(after).toMatchObject({ running: false, startLabel: 'Go', problems: [] });
    expect(after.owner.userId).not.toBe(made.owner.userId);
    expect(after.revision).not.toBe(made.revision);
    expect((await read('apart')).owner.userId).toBe(made.owner.userId);
  });

  it('that asks for more keeps the automation, which waits to be corrected', async () => {
    const { add, make, read, send } = await setUp();
    const { revision } = await add(BLINK);
    await make('actions: [{ blueprint: blinking_light, with: { light: fake_box.light, times: 2 } }]');
    const text = BLINK.replace(/ {4}times:[^]*?default: 3\n/, '    count: { name: Count, type: number }\n').replace('!input times', '!input count');
    const { body } = await send('POST', '/blueprints/blinking_light/compare', { text });
    expect(body).toMatchObject({ valid: true, inputs: { added: ['count'], removed: ['times'] }, automations: [{ valid: false }] });
    expect((await send('PUT', '/blueprints/blinking_light', { revision, text })).status).toBe(200);
    const broken = await read();
    expect(broken.startRefusal).toBe('invalid_automation');
    expect(codes(broken.problems).map(([code, path]) => [code, path])).toEqual([
      ['unknown_input', '/actions/0/with/times'],
      ['missing_input', '/actions/0/with/count'],
    ]);
    expect((await send('POST', '/automations/auto/start', {})).body.error.code).toBe('invalid_automation');
    const fixed = await send('PUT', '/automations/auto/content', { revision: broken.revision, text: 'actions: [{ blueprint: blinking_light, with: { light: fake_box.light, count: 2 } }]' });
    expect(fixed.body).toMatchObject({ problems: [], startRefusal: null });
  });

  it('keeps its kind', async () => {
    const { add, send } = await setUp();
    const { revision } = await add(BLINK);
    expect((await send('PUT', '/blueprints/blinking_light', { revision, text: WAVES })).body.error).toMatchObject({ code: 'invalid_blueprint', problems: [{ code: 'blueprint_kind_changed' }] });
  });
});

describe('detaching', () => {
  it('leaves an ordinary automation, with what was accepted', async () => {
    const { add, make, send } = await setUp();
    await add(CLOSE);
    const { revision } = await make('blueprint: close\nwith: { lock: fake_box.lock }\nallow_critical_unattended: [fake_box.lock]');
    const { body } = await send('POST', '/automations/auto/detach', { revision });
    expect(body).toMatchObject({
      blueprint: null,
      problems: [],
      content: { triggers: [{ time: '22:00' }], actions: [{ set: 'fake_box.lock', to: true }], allow_critical_unattended: ['fake_box.lock'] },
    });
    expect((await send('POST', '/automations/auto/detach', { revision: body.revision })).body.error.code).toBe('not_linked');
  });

  it('comes before the blueprint may be deleted', async () => {
    const { add, make, read, send } = await setUp();
    await add(BLINK);
    await add(BLINK.replace('Blinking light', 'Second'));
    await make('# mine\nactions:\n  - blueprint: blinking_light\n    with: { light: fake_box.light }\n  - blueprint: second\n    with: { light: fake_box.light }');
    const refused = await send('DELETE', '/blueprints/blinking_light');
    expect(refused).toMatchObject({ status: 409, body: { error: { code: 'blueprint_in_use', blockers: [{ kind: 'automation', id: 'auto', name: 'Auto' }] } } });
    expect((await send('DELETE', '/blueprints/blinking_light?automations=detach')).status).toBe(204);
    const { text, problems } = await read();
    expect(problems).toEqual([]);
    expect(text).toContain('# mine');
    expect(text).toContain('blueprint: second');
    expect(text).not.toContain('blinking_light');
    expect((await send('GET', '/blueprints')).body).toHaveLength(1);
  });
});

describe('rights', () => {
  it('to anything about blueprints are those to change automations, a token included', async () => {
    const { add, send, server } = await setUp();
    await add(BLINK);
    const viewer = browser(server, (await signInAs(server, 'viewer')).cookie);
    for (const [method, address, body] of [
      ['GET', '/blueprints'], ['GET', '/blueprints/blinking_light'], ['POST', '/blueprints', { text: BLINK }], ['POST', '/blueprint-previews', { text: BLINK }],
      ['POST', '/blueprint-imports', { address: 'https://gist.github.com/a/abcdef', hash: '0'.repeat(64) }], ['POST', '/blueprints/blinking_light/compare', {}],
      ['PUT', '/blueprints/blinking_light', { revision: 'x', text: BLINK }], ['DELETE', '/blueprints/blinking_light'], ['POST', '/automations/x/detach', { revision: 'x' }],
    ] as const) {
      expect((await viewer(method, address, body)).status, `${method} ${address}`).toBe(403);
    }
    const { body } = await send('POST', '/auth/tokens', { kind: 'api', name: 'T', permissions: ['automations.manage', 'devices.view'] });
    expect((await withToken(server, body.token as string)('GET', '/blueprints')).status).toBe(200);
  });
});

describe('an address', () => {
  it('is that of a file or of a gist on GitHub', () => {
    const file = { kind: 'file', repository: { owner: 'some-one', name: 'rules' }, file: ['main', 'a dir', 'x.yaml'] };
    const source = 'https://github.com/some-one/rules/blob/main/a%20dir/x.yaml';
    expect(parsePlace(` ${source} `)).toEqual({ place: file, source });
    expect(parsePlace(`${source}#L3`)).toEqual({ place: file, source });
    expect(parsePlace('https://raw.githubusercontent.com/some-one/rules/main/a%20dir/x.yaml')).toEqual({ place: file, source });
    expect(parsePlace('https://gist.github.com/some-one/0123456789abcdef#file-my-rules-yaml').place).toEqual({ kind: 'gist', id: '0123456789abcdef', anchor: 'file-my-rules-yaml' });
  });

  it('is refused otherwise', () => {
    for (const text of [
      '', 'some-one/rules', 'http://github.com/a/b/blob/main/x.yaml', 'https://github.com/a/b', 'https://github.com/a/b/tree/main/x', 'https://github.com/a/b/blob/main',
      'https://github.com/a/b/blob/main/../../../c/d/x', 'https://github.com/a/b/blob/main/%2e%2e/x', 'https://github.com/a/b/blob/main/x%2f..%2fy', 'https://github.com/a/b/blob/main//x',
      'https://github.com/a/b/blob/main/x.yaml?token=1', 'https://github.com:8443/a/b/blob/main/x', 'https://me@github.com/a/b/blob/main/x', 'https://github.com\\@evil.example/a/b/blob/main/x',
      'https://github.com/a/b/blob/main/x%00', 'https://github.com/a/b/blob/main/%zz', 'https://github.com/a_b/c/blob/main/x', 'https://gist.github.com/a', 'https://gist.github.com/a/xyz',
      'https://gist.github.com/a/abcdef/raw/x', 'https://gist.github.com/a/abcdef#x', 'file:///etc/passwd', `https://github.com/a/b/blob/main/${'x'.repeat(500)}`,
    ]) {
      expect(() => parsePlace(text), text).toThrow(expect.objectContaining({ code: 'invalid_address' }));
    }
    for (const text of ['https://evil.example/a/b/blob/main/x', 'https://github.com.evil.example/a/b/blob/main/x', 'https://127.0.0.1/a/b/blob/main/x', 'https://api.github.com/a/b/blob/main/x', 'https://github.com@evil.example/a/b'.replace('github.com@', '')]) {
      expect(() => parsePlace(text), text).toThrow(expect.objectContaining({ code: 'address_not_github' }));
    }
  });
});

describe('from GitHub', () => {
  async function withGitHub() {
    const folder = mkdtempSync(join(tmpdir(), 'nexum-github-'));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    const files = join(folder, 'repos/someone/rules/files/main');
    const gist = join(folder, 'gists/0123456789abcdef');
    for (const place of [files, gist]) mkdirSync(place, { recursive: true });
    cpSync(EXAMPLES, files, { recursive: true });
    writeFileSync(join(gist, 'about.md'), 'Read me');
    writeFileSync(join(gist, 'close.yaml'), CLOSE);
    writeFileSync(join(gist, 'my rules.yml'), BLINK);
    const github = await startFakeGitHub(folder);
    onTestFinished(() => github.close());
    return { github, files, ...(await setUp({ github: github.origin })) };
  }
  const address = 'https://github.com/someone/rules/blob/main/evening-waves.yaml';

  it('is shown before it is kept, and only what was shown is', async () => {
    const { github, files, send } = await withGitHub();
    const shown = await send('POST', '/blueprint-previews', { address });
    expect(shown.body).toMatchObject({ text: WAVES, source: address, valid: true, blueprint: { name: 'Evening waves' } });
    expect((await send('GET', '/blueprints')).body).toEqual([]);
    const [request] = github.requests;
    expect(request).toMatchObject({ path: '/raw/someone/rules/main/evening-waves.yaml', headers: { 'user-agent': `nexum-plus/${VERSION}` } });
    expect(request!.headers).not.toHaveProperty('cookie');

    writeFileSync(join(files, 'evening-waves.yaml'), WAVES.replace('Make waves', 'Other'));
    expect((await send('POST', '/blueprint-imports', { address, hash: shown.body.hash })).body.error.code).toBe('content_changed');
    const again = await send('POST', '/blueprint-previews', { address });
    expect(await send('POST', '/blueprint-imports', { address, hash: again.body.hash })).toMatchObject({ status: 201, body: { id: 'evening_waves', source: address } });
  });

  it('is updated only when someone asks, and confirms', async () => {
    const { github, files, make, read, send } = await withGitHub();
    const { hash } = (await send('POST', '/blueprint-previews', { address })).body as { hash: string };
    const { revision } = (await send('POST', '/blueprint-imports', { address, hash })).body as BlueprintDetails;
    await make('blueprint: evening_waves\nwith: { channel: fake_box.channel_a }');
    expect((await send('POST', '/blueprints/evening_waves/compare', {})).body).toMatchObject({ same: true });
    writeFileSync(join(files, 'evening-waves.yaml'), WAVES.replace('Make waves', 'Go'));
    const asked = github.requests.length;
    const changes = (await send('POST', '/blueprints/evening_waves/compare', {})).body as BlueprintChanges;
    expect(changes).toMatchObject({ same: false, revision, automations: [{ changesOwner: false }] });
    expect(github.requests.length).toBe(asked + 1);
    expect((await read()).startLabel).toBe('Make waves');
    expect((await send('PUT', '/blueprints/evening_waves', { revision, hash })).body.error.code).toBe('content_changed');
    expect((await send('PUT', '/blueprints/evening_waves', { revision, hash: changes.hash })).body).toMatchObject({ source: address });
    expect((await read()).startLabel).toBe('Go');
    // Written here from then on.
    const { revision: now } = (await send('GET', '/blueprints/evening_waves')).body as BlueprintDetails;
    expect((await send('PUT', '/blueprints/evening_waves', { revision: now, text: WAVES })).body).toMatchObject({ source: null });
    expect((await send('POST', '/blueprints/evening_waves/compare', {})).body.error.code).toBe('no_source');
  });

  it('may be a gist: the file named, or the first that holds rules', async () => {
    const { github, send } = await withGitHub();
    const gist = 'https://gist.github.com/someone/0123456789abcdef';
    expect((await send('POST', '/blueprint-previews', { address: gist })).body.blueprint.name).toBe('Close');
    expect((await send('POST', '/blueprint-previews', { address: `${gist}#file-my-rules-yml` })).body.blueprint.name).toBe('Blinking light');
    expect((await send('POST', '/blueprint-previews', { address: `${gist}#file-nothing` })).body.error.code).toBe('unknown_file');
    expect(new Set(github.requests.map(({ path }) => path))).toEqual(new Set(['/api/gists/0123456789abcdef']));
  });

  it('is refused when it is elsewhere, too large, or no text', async () => {
    const { github, files, send } = await withGitHub();
    const codeOf = async (file: string) => (await send('POST', '/blueprint-previews', { address: file })).body.error?.code as string;
    const at = (name: string) => address.replace('evening-waves.yaml', name);
    expect(await codeOf('https://evil.example/someone/rules/blob/main/x')).toBe('address_not_github');
    expect(github.requests).toEqual([]);
    writeFileSync(join(files, 'large.yaml'), '#'.repeat(64 * 1024 + 1));
    writeFileSync(join(files, 'picture.yaml'), Buffer.from([0x89, 0x50, 0xff, 0xfe]));
    writeFileSync(join(files, 'zero.yaml'), 'a\0b');
    expect(await codeOf(at('nothing.yaml'))).toBe('unknown_file');
    expect(await codeOf(at('large.yaml'))).toBe('text_too_long');
    expect(await codeOf(at('picture.yaml'))).toBe('not_a_text');
    expect(await codeOf(at('zero.yaml'))).toBe('not_a_text');
    github.intercept = (_path, response) => {
      response.writeHead(302, { location: 'https://evil.example/' }).end();
      return true;
    };
    expect(await codeOf(address)).toBe('repository_moved');
  });
});
