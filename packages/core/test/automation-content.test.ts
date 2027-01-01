import { describe, expect, it } from 'vitest';
import { evaluate } from '../src/automations/conditions.ts';
import { parseDuration, type AutomationContent, type Condition } from '../src/automations/content.ts';
import { readText, writeText } from '../src/automations/text.ts';
import { walk, type Draws } from '../src/automations/walk.ts';

const codesOf = (text: string) => readText(text).problems.map(({ code, path, line }) => [code, path, line]);

const FULL = `# Evening
when_running: restart
triggers:
  - time: "21:30"
    days: [fri, sat]
  - attribute: box.battery   # the small one
    below: 20
  - capability: box.light
    changes: true
  - device: box
    becomes: available
  - automation: other
    ends: any
  - button: Go
conditions:
  - any:
      - { after: "20:00", before: "06:00" }
      - not: { device: box, is: unavailable }
actions:
  - set: box.level
    to: { between: [10, 20] }
    over: 10s
    note: Slowly
  - wait: { between: [5s, 1m30s] }
  - repeat: 3
    until: { attribute: box.battery, below: 5 }
    actions:
      - pick:
          - weight: 2
            actions: [{ act: box.beep }]
          - actions: [{ wait: 500ms }]
  - choose:
      - if: { capability: box.light, is: true }
        actions: [{ set: box.light, to: false }]
    else:
      - together:
          - actions: [{ wait: 1s }]
          - actions:
              - play: box.level
                points: [{ at: 0s, value: 0 }, { at: 1s, value: 10 }]
                loop: true
                for: 10s
  - wait_until: { attribute: box.battery, above: 50 }
    at_most: 1h
  - end_pattern: box.level
  - start_automation: other
  - stop_automation: other
  - finish: safe
`;

describe('the text of an automation', () => {
  it('has one button at most, with a short text', () => {
    const triggers = (list: string) => codesOf(`triggers: [${list}]\nactions: [{ wait: 1s }]`);
    expect(triggers('{ button: true }')).toEqual([]);
    expect(triggers(`{ button: ${'x'.repeat(40)} }`)).toEqual([]);
    expect(triggers(`{ button: ${'x'.repeat(41)} }`)).toEqual([['invalid_value', '/triggers/0/button', 1]]);
    expect(triggers('{ button: false }')).toEqual([['invalid_value', '/triggers/0/button', 1]]);
    expect(triggers('{ button: Go, days: [mon] }')).toEqual([['unknown_key', '/triggers/0/days', 1]]);
    expect(triggers('{ button: Go }, { time: "10:00" }, { button: true }')).toEqual([['too_many', '/triggers/2', 1]]);
  });

  it('may say everything the format has', () => {
    const { content, problems } = readText(FULL);
    expect(problems).toEqual([]);
    expect(content).toMatchObject({ when_running: 'restart', actions: { length: 9 } });
  });

  it.each([
    ['', [['invalid_value', '', 1]]],
    ['actions: []', [['invalid_value', '/actions', 1]]],
    ['actions:\n  - wait: 5', [['invalid_duration', '/actions/0/wait', 2]]],
    ['actions:\n  - wait: 5s\n    colour: red', [['unknown_key', '/actions/0/colour', 3]]],
    ['actions:\n  - wait: 5s\n    to: 3', [['unknown_key', '/actions/0/to', 3]]],
    ['actions:\n  - wait: 5s\n    set: a.b\n    to: 1', [['invalid_value', '/actions/0', 2]]],
    ['actions:\n  - wait: 10ms', [['invalid_duration', '/actions/0/wait', 2]]],
    ['actions:\n  - wait: { between: [9s, 2s] }', [['invalid_value', '/actions/0/wait/between', 2]]],
    ['actions:\n  - set: box\n    to: 1', [['invalid_target', '/actions/0/set', 2]]],
    ['actions:\n  - set: box.level', [['missing_key', '/actions/0', 2]]],
    ['actions:\n  - set: box.level\n    to: "{{ states }}"\n    over: abc', [['invalid_duration', '/actions/0/over', 4]]],
    ['actions:\n  - repeat: 0\n    actions: [{ wait: 1s }]', [['invalid_value', '/actions/0/repeat', 2]]],
    ['actions: [{ wait: 1s }]\ntriggers:\n  - time: 21:30', []],
    ['actions: [{ wait: 1s }]\ntriggers:\n  - time: "25:00"', [['invalid_time', '/triggers/0/time', 3]]],
    ['actions: [{ wait: 1s }]\nscript: log(1)', [['unknown_key', '/actions', 1], ['missing_key', '', 1]]],
    ['uses: {}\nscript: |\n  log(1)\n  const = 3', [['script_syntax', '/script', 4]]],
    ['uses: {}\nscript: |\n  log(1)\n  await import("node:fs")', [['script_import', '/script', 4]]],
    ['a: &x [1]\nb: *x', [['yaml_unsupported', '', 1]]],
    ['actions: !!js/function "x"', [['yaml_syntax', '', 1]]],
    ['actions: [{ wait: 1s }]\nactions: []', [['yaml_syntax', '', 2]]],
    ['actions: [', [['yaml_syntax', '', 1]]],
    ['actions: [{ wait: 1s }]\n---\nactions: []', [['yaml_syntax', '', 2]]],
    ['__proto__: { a: 1 }\nactions: [{ wait: 1s }]', [['unknown_key', '/__proto__', 1]]],
  ])('tells what is wrong, and where: %j', (text, expected) => {
    expect(codesOf(text)).toEqual(expected);
  });

  it('is limited in size, in depth and in number', () => {
    expect(codesOf(`# ${'x'.repeat(70_000)}`)[0]![0]).toBe('text_too_long');
    expect(codesOf('actions: ' + '['.repeat(20_000))[0]![0]).toMatch(/yaml_syntax|too_deep/);
    const nested = (depth: number): string => (depth === 0 ? '[{ wait: 1s }]' : `[{ repeat: 2, actions: ${nested(depth - 1)} }]`);
    expect(codesOf(`actions: ${nested(7)}`)).toEqual([]);
    expect(codesOf(`actions: ${nested(8)}`)[0]![0]).toBe('too_deep');
    expect(codesOf(`actions:\n${'  - wait: 1s\n'.repeat(501)}`)).toContainEqual(['too_many', '/actions', 1]);
    expect(codesOf(`actions:\n  - repeat: 2\n    actions:\n${'      - wait: 1s\n'.repeat(500)}`)[0]![0]).toBe('too_many');
  });

  it('keeps its comments when only its content is sent', () => {
    const content = structuredClone(readText(FULL).content) as AutomationContent & { actions: object[] };
    content.actions[1] = { wait: '7s' };
    content.actions.splice(4, 1);
    const text = writeText(content, FULL);
    expect(text).toContain('# Evening');
    expect(text).toContain('# the small one');
    expect(text).toContain('wait: 7s');
    expect(text).not.toContain('at_most');
    expect(readText(text).content).toEqual(content);
  });

  it('puts what comes into an empty list on lines of its own', () => {
    expect(writeText({ actions: [{ wait: '1s' }] }, '# Empty\nactions: []\n')).toBe('# Empty\nactions:\n  - wait: 1s\n');
  });

  it('is written from a content alone', () => {
    const { content } = readText(FULL);
    expect(readText(writeText(content!)).content).toEqual(content);
  });

  it('reads durations', () => {
    expect(['1h30m', '10s', '1.5s', '500ms', '1m0s', ''].map(parseDuration)).toEqual([5_400_000, 10_000, 1_500, 500, 60_000, undefined]);
    expect(['1', '-1s', '1d', '1s1m', ' 1s'].map(parseDuration)).toEqual(Array(5).fill(undefined));
  });
});

describe('a condition', () => {
  const values: Record<string, unknown> = { 'attribute.battery': 50, 'capability.light': true, 'attribute.silent': null, available: true };
  const met = (condition: Condition, now = new Date(2027, 0, 1, 23, 0)) =>
    evaluate(condition, { read: (_device, key) => (values[key] ?? null) as number | null, now: () => now });

  it('compares values, bounds excluded', () => {
    expect(met({ attribute: 'box.battery', above: 49, below: 51 })).toBe(true);
    expect(met({ attribute: 'box.battery', above: 50 })).toBe(false);
    expect(met({ capability: 'box.light', is: true })).toBe(true);
    expect(met({ device: 'box', is: 'available' })).toBe(true);
  });

  it('is not met, nor its contrary, when a value is unknown', () => {
    const silent: Condition = { attribute: 'box.silent', above: 10 };
    expect(met(silent)).toBeNull();
    expect(met({ not: silent })).toBeNull();
    expect(met({ any: [silent, { capability: 'box.light', is: true }] })).toBe(true);
    expect(met({ all: [silent, { capability: 'box.light', is: false }] })).toBe(false);
    expect(met({ all: [silent, { capability: 'box.light', is: true }] })).toBeNull();
  });

  it('knows windows that go through midnight, and days', () => {
    expect(met({ after: '22:00', before: '06:00' })).toBe(true);
    expect(met({ after: '22:00', before: '06:00' }, new Date(2027, 0, 1, 6, 0))).toBe(false);
    expect(met({ after: '06:00', before: '22:00' })).toBe(false);
    expect(met({ days: ['fri'] })).toBe(true);
    expect(met({ days: ['sat'], after: '20:00' })).toBe(false);
  });
});

describe('the steps of an automation', () => {
  const steps = (text: string, answers: boolean[] = [], chance = 0.99) => {
    const { content } = readText(text);
    const draws: Draws = { chance: () => chance, value: () => 15, duration: () => 5_000 };
    const walked = walk((content as { actions: [] }).actions, '/actions', draws);
    const seen: string[] = [];
    for (let step = walked.next().value; step && seen.length < 50; ) {
      seen.push(`${step.type === 'decision' ? '?' : ''}${step.path}${step.pass ? ` ${step.pass}/${step.passes}` : ''}`);
      step = walked.next(step.type === 'decision' ? answers.shift() : undefined).value;
    }
    return seen;
  };

  it('repeat, a number of times or until something', () => {
    expect(steps('actions: [{ repeat: 2, actions: [{ wait: 1s }] }]')).toEqual(['/actions/0/actions/0 1/2', '/actions/0/actions/0 2/2']);
    expect(steps('actions: [{ repeat: { between: [1, 3] }, actions: [{ wait: 1s }] }]')).toHaveLength(3);
    const until = 'actions: [{ repeat: forever, until: { device: box, is: available }, actions: [{ wait: 1s }] }]';
    expect(steps(until, [false, true])).toHaveLength(4);
  });

  it('follow the first branch that suits, or the other one', () => {
    const text = 'actions: [{ choose: [{ if: { device: a, is: available }, actions: [{ wait: 1s }] }, { if: { device: b, is: available }, actions: [{ wait: 2s }] }], else: [{ wait: 3s }] }]';
    expect(steps(text, [false, true])).toEqual(['?/actions/0/choose/0/if', '?/actions/0/choose/1/if', '/actions/0/choose/1/actions/0']);
    expect(steps(text, [false, false]).at(-1)).toBe('/actions/0/else/0');
  });

  it('pick by weight', () => {
    const text = 'actions: [{ pick: [{ weight: 9, actions: [{ wait: 1s }] }, { actions: [{ wait: 2s }] }] }]';
    expect(steps(text, [], 0.89)).toEqual(['/actions/0/pick/0/actions/0']);
    expect(steps(text, [], 0.91)).toEqual(['/actions/0/pick/1/actions/0']);
  });
});
