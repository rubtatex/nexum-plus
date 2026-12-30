import { describe, expect, it } from 'vitest';
import { describeComponent, encode, toDescriptor, toValues } from '../src/description.ts';
import { parseAnswer, parseAttributes, parseIntroduction, parsePairs, setCommand } from '../src/protocol.ts';

describe('An introduction', () => {
  it('tells the generation of the protocol', () => {
    expect(parseIntroduction('introduce;airValve,1000,0')).toEqual({
      type: 'airValve',
      firmware: '1000',
      generation: 'legacy',
    });
    expect(parseIntroduction('introduce;type:airValve,fw:10000,protocol:10000;status:ok')).toEqual({
      type: 'airValve',
      firmware: '10000',
      generation: 'v1',
    });
  });

  it.each([
    'introduce;',
    'introduce;airValve,1000',
    'introduce;airValve,one,0',
    'introduce;type:airValve,fw:1;status:ok',
    'introduce;type:,fw:1,protocol:1;status:ok',
    'introduce;type:airValve,fw:1,protocol:1',
    'introduce;type:airValve,fw:1,protocol:1;status:error,reason:busy',
    'introduce;type:airValve,fw:1,protocol:1;status:ok;more',
  ])('is refused when incomplete: %s', (line) => expect(() => parseIntroduction(line)).toThrow());
});

describe('An answer', () => {
  it('may lack its result in the legacy protocol only', () => {
    expect(parseAnswer('status;level:5', 'legacy')).toEqual({ data: 'level:5' });
    expect(() => parseAnswer('status;level:5', 'v1')).toThrow();
  });

  it('gives the reason of a refusal', () => {
    expect(parseAnswer('set-level 9;;error,out of range', 'legacy').error).toBe('out of range');
    expect(parseAnswer('set level 9;;status:error,reason:out of range', 'v1').error).toBe('out of range');
    expect(parseAnswer('set level 9;;status:error', 'v1').error).toBe('no reason given');
  });

  it('is refused when its result means nothing', () => {
    expect(() => parseAnswer('a;b;maybe', 'legacy')).toThrow();
    expect(() => parseAnswer('a;b;status:maybe', 'v1')).toThrow();
  });
});

it('Pairs without a name are dropped', () => {
  expect([...parsePairs('a:1,,:2,b,c:,a:3')]).toEqual([['a', '1'], ['c', '']]);
});

it('Commands are written differently by each generation', () => {
  expect(setCommand('level', '42', 'legacy')).toBe('set-level 42');
  expect(setCommand('level', '42', 'v1')).toBe('set level 42');
});

describe('Definitions', () => {
  const typeOf = (definition: string, generation: 'legacy' | 'v1') =>
    parseAttributes(`x:${definition}`, generation)[0]?.type;

  it('are read in v1', () => {
    expect(typeOf('ro[bool]', 'v1')).toEqual({ kind: 'boolean' });
    expect(typeOf('ro[float]', 'v1')).toEqual({ kind: 'number' });
    expect(typeOf('rw[int(5..100)]', 'v1')).toEqual({ kind: 'range', min: 5, max: 100 });
    expect(typeOf('rw[str(low|high|low|)]', 'v1')).toEqual({ kind: 'choice', options: ['low', 'high'] });
    expect(typeOf('rw[int(1|2|3)]', 'v1')).toEqual({ kind: 'choice', options: ['1', '2', '3'] });
    expect(typeOf('rw[float(0.5..2.5)]', 'v1')).toEqual({ kind: 'number', min: 0.5, max: 2.5 });
    expect(typeOf('rw[int(7..7)]', 'v1')).toEqual({ kind: 'number' });
    expect(typeOf('rw[0-99]', 'v1')).toEqual({ kind: 'unknown' });
    expect(typeOf('rw[colour]', 'v1')).toEqual({ kind: 'unknown' });
  });

  it('are read in the legacy protocol', () => {
    expect(typeOf('rw[0-99]', 'legacy')).toEqual({ kind: 'range', min: 0, max: 99 });
    expect(typeOf('rw[low|high]', 'legacy')).toEqual({ kind: 'choice', options: ['low', 'high'] });
    expect(typeOf('rw[single]', 'legacy')).toEqual({ kind: 'choice', options: ['single'] });
  });

  it('are dropped without the right shape', () => {
    expect(parseAttributes('a:rx[bool],b:rw,c:rw[],d:ro[bool]', 'v1').map(({ name }) => name)).toEqual(['d']);
  });
});

describe('The description', () => {
  const describe = (attributes: string) =>
    describeComponent({
      introduction: 'introduce;type:x,fw:1,protocol:1;status:ok',
      attributes: `attributes;${attributes};status:ok`,
    });

  it('is conservative with everything that can be written', () => {
    const { capabilities, attributes } = toDescriptor(
      'id',
      describe('airFlow:rw[int(10..50)],on:wo[bool],preset:rw[str(a|b)],label:rw[str],delay:rw[int],secret:wo[int]'),
    );
    const common = { role: 'other', sensitivity: 'high', linkLoss: 'unknown' };
    expect(capabilities).toEqual([
      expect.objectContaining({
        ...common,
        key: 'air_flow',
        name: 'airFlow',
        kind: 'level',
        safeValue: 10,
        limits: { max: 50, maxRise: 10 },
      }),
      expect.objectContaining({ ...common, key: 'on', kind: 'toggle', safeValue: false }),
      expect.objectContaining({ ...common, key: 'preset', kind: 'choice', safeValue: null }),
      expect.objectContaining({ ...common, key: 'label', kind: 'text', safeValue: null }),
    ]);
    // Without bounds, it is only shown.
    expect(attributes).toEqual([expect.objectContaining({ key: 'delay', kind: 'number' })]);
  });

  it('gives each attribute a key of its own', () => {
    const { fields } = describe('airFlow:ro[int],air-flow:ro[int],2nd:ro[int],é:ro[int]');
    expect(fields.map(({ key }) => key)).toEqual(['air_flow', 'air_flow_2', 'value_2nd', 'value_']);
  });

  it('reads values, and leaves unknown what makes no sense', () => {
    const { fields } = describe('on:ro[bool],level:ro[int(0..9)],t:ro[float],m:ro[str(a|b)],s:ro[str],gone:ro[int]');
    expect(toValues(fields, parsePairs('on:1,level:x,t:36.6,m:c,s:hello,gone:,other:3')).attributes).toEqual({
      on: true,
      level: null,
      t: 36.6,
      m: null,
      s: 'hello',
      gone: null,
    });
  });

  it('refuses a text the protocol cannot carry', () => {
    expect(encode('two words')).toBe('two words');
    for (const text of ['', 'a;b', 'a:b', 'a,b', 'a\nset level 99']) expect(() => encode(text)).toThrow();
  });
});
