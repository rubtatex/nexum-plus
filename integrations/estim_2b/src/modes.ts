import type { CapabilityRole } from '@nexumplus/sdk';

/** In the order of their numbers on the box. */
export const MODES = [
  { value: 'pulse', label: 'Pulse' },
  { value: 'bounce', label: 'Bounce' },
  { value: 'continuous', label: 'Continuous' },
  { value: 'a_split', label: 'A split' },
  { value: 'b_split', label: 'B split' },
  { value: 'wave', label: 'Wave' },
  { value: 'waterfall', label: 'Waterfall' },
  { value: 'squeeze', label: 'Squeeze' },
  { value: 'milk', label: 'Milk' },
  { value: 'throb', label: 'Throb' },
  { value: 'thrust', label: 'Thrust' },
  { value: 'random', label: 'Random' },
  { value: 'step', label: 'Step' },
  { value: 'training', label: 'Training' },
] as const;

type Mode = (typeof MODES)[number]['value'];

export interface Parameter {
  key: string;
  name: string;
  role: CapabilityRole;
  /** Which of the two parameters of the box it is. */
  slot: 'c' | 'd';
  modes: Mode[];
}

/** The box has two parameters, whose meaning changes with the mode. */
export const PARAMETERS: Parameter[] = [
  { key: 'pulse_rate', name: 'Pulse rate', role: 'frequency', slot: 'c', modes: ['pulse'] },
  { key: 'bounce_rate', name: 'Bounce rate', role: 'frequency', slot: 'c', modes: ['bounce'] },
  { key: 'continuous_feel', name: 'Pulse feel', role: 'other', slot: 'c', modes: ['continuous'] },
  { key: 'b_pulse_rate', name: 'B pulse rate', role: 'frequency', slot: 'c', modes: ['a_split'] },
  { key: 'a_pulse_rate', name: 'A pulse rate', role: 'frequency', slot: 'c', modes: ['b_split'] },
  { key: 'flow', name: 'Flow', role: 'speed', slot: 'c', modes: ['wave', 'waterfall'] },
  { key: 'pulse_speed', name: 'Pulse speed', role: 'speed', slot: 'c', modes: ['squeeze', 'milk'] },
  { key: 'range', name: 'Range', role: 'range', slot: 'c', modes: ['throb', 'thrust', 'random'] },
  { key: 'step_size', name: 'Step size', role: 'other', slot: 'c', modes: ['step'] },
  { key: 'jump_size', name: 'Jump size', role: 'other', slot: 'c', modes: ['training'] },
  {
    key: 'pulse_feel',
    name: 'Pulse feel',
    role: 'other',
    slot: 'd',
    modes: ['pulse', 'bounce', 'a_split', 'b_split', 'random', 'step', 'training'],
  },
  { key: 'granularity', name: 'Granularity', role: 'other', slot: 'd', modes: ['wave', 'waterfall'] },
  { key: 'feel', name: 'Feel', role: 'other', slot: 'd', modes: ['squeeze', 'milk'] },
];
