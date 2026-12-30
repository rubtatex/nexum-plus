import type { Capability, DeviceDescriptor } from '@nexumplus/sdk';
import { MODES, POWER_LEVELS } from './protocol.ts';

const channel = (letter: 'A' | 'B'): Capability => ({
  key: `channel_${letter.toLowerCase()}`,
  name: `Channel ${letter}`,
  group: 'Channels',
  kind: 'level',
  role: 'estim_intensity',
  sensitivity: 'high',
  min: 0,
  max: 100,
  step: 1,
  unit: '%',
  safeValue: 0,
  limits: { max: 100, maxRise: 20 },
  // Our choice, not one of the manual.
  initialLimit: { max: 50 },
  linkLoss: 'keeps',
});

const POWER_LABELS = { low: 'Low', normal: 'Normal', high: 'High' };

/** All of it changes what is felt at a given level, hence the sensitivities. Without a level, none does anything. */
export const describeBox = (entryId: string): DeviceDescriptor => ({
  key: `${entryId}:box`,
  name: 'ET-312',
  info: { manufacturer: 'Erostek', model: 'ET-312' },
  attributes: [
    { key: 'battery', name: 'Battery', role: 'battery', kind: 'number', unit: '%', min: 0, max: 100 },
    { key: 'plugged_in', name: 'Plugged in', role: 'status', kind: 'boolean' },
    {
      key: 'control',
      name: 'Controlled by',
      role: 'status',
      kind: 'choice',
      options: [
        { value: 'knobs', label: 'Its knobs' },
        { value: 'server', label: 'Nexum+, knobs disabled' },
      ],
    },
  ],
  capabilities: [
    channel('A'),
    channel('B'),
    {
      key: 'mode',
      name: 'Mode',
      kind: 'choice',
      role: 'mode',
      sensitivity: 'high',
      options: [...MODES].map(([value, label]) => ({ value: String(value), label })),
      safeValue: null,
      limits: { maxActiveMs: null },
      linkLoss: 'keeps',
    },
    {
      key: 'multi_adjust',
      name: 'Multi Adjust',
      kind: 'number',
      role: 'other',
      sensitivity: 'high',
      min: 0,
      max: 100,
      step: 1,
      unit: '%',
      safeValue: null,
      limits: { max: 100 },
      linkLoss: 'keeps',
    },
    {
      key: 'power_level',
      name: 'Power level',
      kind: 'choice',
      role: 'power',
      sensitivity: 'high',
      options: POWER_LEVELS.map((value) => ({ value, label: POWER_LABELS[value] })),
      safeValue: null,
      limits: { maxActiveMs: null },
      linkLoss: 'keeps',
    },
  ],
});
