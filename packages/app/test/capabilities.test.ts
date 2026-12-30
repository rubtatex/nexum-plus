import type { Capability } from '@nexumplus/core/api-types';
import { describe, expect, it } from 'vitest';
import {
  bound,
  ceilingRange,
  decimalsOf,
  groupCapabilities,
  isRelevant,
  needsConfirmation,
  type NumericCapability,
} from '../src/devices/capabilities.ts';

const level = (changes: Partial<Extract<Capability, { kind: 'level' }>> = {}): NumericCapability => ({
  key: 'level',
  name: 'Level',
  kind: 'level',
  role: 'vibration',
  sensitivity: 'low',
  min: 0,
  max: 100,
  step: 1,
  safeValue: 0,
  ...changes,
});
const toggle = (changes: Partial<Extract<Capability, { kind: 'toggle' }>> = {}): Capability => ({
  key: 'toggle',
  name: 'Toggle',
  kind: 'toggle',
  role: 'lock',
  sensitivity: 'critical',
  safeValue: false,
  ...changes,
});

describe('capabilities', () => {
  it('brings a value onto a step, never beyond the limit', () => {
    expect(bound(level(), 41.6, 100)).toBe(42);
    expect(bound(level(), 95, 90)).toBe(90);
    expect(bound(level({ step: 20 }), 95, 90)).toBe(80);
    expect(bound(level({ step: 30 }), 100, 100)).toBe(100);
    expect(bound(level({ max: 1, step: 0.1 }), 0.3, 1)).toBe(0.3);
    expect(bound(level({ min: 5 }), 0, 100)).toBe(5);
  });

  it('applies a limit in both directions on a signed range', () => {
    const rotation = level({ min: -100, step: 5 });
    expect(bound(rotation, -80, 42)).toBe(-40);
    expect(bound(rotation, 80, 42)).toBe(40);
  });

  it('knows which ceilings a user may set', () => {
    expect(ceilingRange(level({ limits: { max: 90 } }))).toEqual({ min: 0, max: 90 });
    expect(ceilingRange(level({ min: 5, safeValue: 10 }))).toEqual({ min: 10, max: 100 });
    expect(ceilingRange(level({ min: -100, safeValue: -20 }))).toEqual({ min: 20, max: 100 });
  });

  it('shows the decimals of the step', () => {
    expect(decimalsOf(level())).toBe(0);
    expect(decimalsOf(level({ step: 0.25 }))).toBe(2);
  });

  it('asks before leaving a critical safe value, never before going back', () => {
    expect(needsConfirmation(toggle(), false, true)).toBe(true);
    expect(needsConfirmation(toggle(), null, true)).toBe(true);
    expect(needsConfirmation(toggle(), true, false)).toBe(false);
    expect(needsConfirmation(toggle({ sensitivity: 'high' }), false, true)).toBe(false);
    const inflation = level({ sensitivity: 'critical' });
    expect(needsConfirmation(inflation, 0, 10)).toBe(true);
    expect(needsConfirmation(inflation, 10, 20)).toBe(false);
    // Nothing is known to be safe.
    expect(needsConfirmation(toggle({ safeValue: null }), true, false)).toBe(true);
  });

  it('leaves out what has no effect in the present mode, unless it is away from its safe value', () => {
    const extra = level({ key: 'extra', when: { capability: 'mode', in: ['pulse'] } });
    expect(isRelevant(extra, { 'capability.mode': 'pulse' })).toBe(true);
    expect(isRelevant(extra, { 'capability.mode': 'waves', 'capability.extra': 0 })).toBe(false);
    expect(isRelevant(extra, { 'capability.mode': 'waves', 'capability.extra': 4 })).toBe(true);
    expect(isRelevant(extra, { 'capability.mode': null })).toBe(true);
  });

  it('keeps groups together and puts levels side by side', () => {
    const groups = groupCapabilities([
      level({ key: 'a', group: 'Channels' }),
      toggle({ key: 'light' }),
      level({ key: 'b', group: 'Channels' }),
      level({ key: 'c' }),
    ]);
    expect(
      groups.map(({ name, rows }) => [name, rows.map((row) => [row.layout, row.capabilities.map(({ key }) => key)])]),
    ).toEqual([
      ['Channels', [['levels', ['a', 'b']]]],
      [undefined, [['single', ['light']], ['levels', ['c']]]],
    ]);
  });
});
