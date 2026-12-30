import type { Capability, DeviceDescriptor } from '@nexumplus/sdk';
import type { CoyoteEntry } from './entry.ts';
import { modelOf } from './generations.ts';
import { CHANNELS, FRAME_MS, MAX_HZ, MAX_STRENGTH, MIN_HZ, type Channel } from './link.ts';
import { NO_WAVEFORM, TUNABLE_WAVEFORMS, WAVEFORM_OPTIONS } from './waveforms.ts';

/** A quarter of the range: the rest is only for whoever asks for it. */
const INITIAL_STRENGTH = MAX_STRENGTH / 4;

export const DEFAULT_WAVEFORM = 'steady';
export const DEFAULT_HZ = 100;

export function describeCoyote({ id, generation }: CoyoteEntry): DeviceDescriptor {
  // The 2.0 takes one pair of values for 100 ms, the 3.0 four of them.
  const pointsPerFrame = generation === 3 ? 4 : 1;
  return {
    key: id,
    name: 'Coyote',
    info: { manufacturer: 'DG-LAB', model: modelOf(generation) },
    minCommandIntervalMs: FRAME_MS,
    attributes: [{ key: 'battery', name: 'Battery', role: 'battery', kind: 'number', unit: '%', min: 0, max: 100 }],
    capabilities: CHANNELS.flatMap((channel) => describeChannel(channel, pointsPerFrame)),
  };
}

function describeChannel(channel: Channel, pointsPerFrame: number): Capability[] {
  const letter = channel.toUpperCase();
  const group = `Channel ${letter}`;
  return [
    {
      key: `channel_${channel}`,
      name: `Strength ${letter}`,
      kind: 'level',
      role: 'estim_intensity',
      sensitivity: 'high',
      group,
      min: 0,
      max: MAX_STRENGTH,
      step: 1,
      safeValue: 0,
      limits: { max: MAX_STRENGTH, maxRise: 20 },
      initialLimit: { max: INITIAL_STRENGTH },
      linkLoss: 'stops',
    },
    {
      key: `waveform_${channel}`,
      name: `Waveform ${letter}`,
      kind: 'choice',
      role: 'mode',
      sensitivity: 'low',
      group,
      options: WAVEFORM_OPTIONS,
      safeValue: null,
    },
    {
      key: `frequency_${channel}`,
      name: `Frequency ${letter}`,
      kind: 'number',
      role: 'frequency',
      sensitivity: 'low',
      group,
      when: { capability: `waveform_${channel}`, in: TUNABLE_WAVEFORMS },
      min: MIN_HZ,
      max: MAX_HZ,
      step: 1,
      unit: 'Hz',
      safeValue: null,
    },
    {
      // Only a share of the strength, which has its own ceiling and rise. A rise limited here as well would
      // flatten every waveform that is streamed.
      key: `pulse_${channel}`,
      name: `Pulse intensity ${letter}`,
      kind: 'level',
      role: 'pulse_width',
      sensitivity: 'high',
      group,
      when: { capability: `waveform_${channel}`, in: [NO_WAVEFORM] },
      min: 0,
      max: 100,
      step: 1,
      unit: '%',
      safeValue: 0,
      limits: { max: 100 },
      linkLoss: 'stops',
      pattern: { stepMs: FRAME_MS / pointsPerFrame, pointsPerFrame, with: [`frequency_${channel}`] },
    },
  ];
}
