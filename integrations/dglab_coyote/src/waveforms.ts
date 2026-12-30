import type { Option } from '@nexumplus/sdk';
import type { Pulse } from './link.ts';

/** Goes in a straight line from the first value to the second. */
interface Segment {
  /** A multiple of 100, so that the Coyote 2.0, which takes ten values a second, plays the same. */
  durationMs: number;
  intensity: [from: number, to: number];
  /** That of the channel when absent. */
  hz?: [from: number, to: number];
}

interface Waveform {
  value: string;
  label: string;
  /** Repeated. */
  segments: Segment[];
}

export const WAVEFORMS: readonly Waveform[] = [
  { value: 'steady', label: 'Steady', segments: [{ durationMs: 1000, intensity: [100, 100] }] },
  {
    value: 'pulse',
    label: 'Pulse',
    segments: [
      { durationMs: 200, intensity: [100, 100] },
      { durationMs: 300, intensity: [0, 0] },
    ],
  },
  {
    value: 'wave',
    label: 'Wave',
    segments: [
      { durationMs: 1000, intensity: [0, 100] },
      { durationMs: 1000, intensity: [100, 0] },
    ],
  },
  {
    value: 'heartbeat',
    label: 'Heartbeat',
    segments: [
      { durationMs: 100, intensity: [100, 100] },
      { durationMs: 100, intensity: [0, 0] },
      { durationMs: 100, intensity: [70, 70] },
      { durationMs: 700, intensity: [0, 0] },
    ],
  },
  {
    value: 'climb',
    label: 'Climb',
    segments: [
      { durationMs: 3000, intensity: [0, 100] },
      { durationMs: 1000, intensity: [0, 0] },
    ],
  },
  {
    value: 'sweep',
    label: 'Sweep',
    segments: [
      { durationMs: 2000, intensity: [100, 100], hz: [10, 100] },
      { durationMs: 2000, intensity: [100, 100], hz: [100, 10] },
    ],
  },
];

export const NO_WAVEFORM = 'none';

export const WAVEFORM_OPTIONS: Option[] = [
  ...WAVEFORMS.map(({ value, label }) => ({ value, label })),
  { value: NO_WAVEFORM, label: 'None' },
];

/** Those that the frequency of the channel changes. */
export const TUNABLE_WAVEFORMS = [
  ...WAVEFORMS.filter(({ segments }) => segments.some(({ hz }) => !hz)).map(({ value }) => value),
  NO_WAVEFORM,
];

/** What a waveform gives at a moment from its beginning. Undefined when there is none of that name. */
export function sampleWaveform(name: string, atMs: number, channelHz: number): Pulse | undefined {
  const segments = WAVEFORMS.find(({ value }) => value === name)?.segments;
  if (!segments) return undefined;
  let rest = atMs % segments.reduce((total, { durationMs }) => total + durationMs, 0);
  for (const { durationMs, intensity, hz } of segments) {
    if (rest < durationMs) {
      const between = ([from, to]: [number, number]) => from + ((to - from) * rest) / durationMs;
      return { intensity: between(intensity), hz: hz ? between(hz) : channelHz };
    }
    rest -= durationMs;
  }
  return undefined;
}
