import type { Capability, DeviceDescriptor } from '@nexumplus/sdk';
import type { VirtualEntry } from './entry.ts';

export const channelKeys = (channels: number) =>
  ['channel_a', 'channel_b', 'channel_c', 'channel_d'].slice(0, channels);

/** `playsAudio`: its beep is a real one. */
export function describeBox(entryId: string, { name, channels, lock }: VirtualEntry, playsAudio = false): DeviceDescriptor {
  const levels = channelKeys(channels).map((key): Capability => {
    const letter = key.slice(-1).toUpperCase();
    return {
      key,
      name: `Channel ${letter}`,
      kind: 'level',
      role: 'estim_intensity',
      sensitivity: 'high',
      group: 'Channels',
      min: 0,
      max: 100,
      step: 1,
      unit: '%',
      safeValue: 0,
      limits: { max: 90, maxRise: 50 },
      initialLimit: { max: 45 },
      linkLoss: 'stops',
      // Fed like a real box of that kind: ten times a second, four pulses each time.
      pattern: { stepMs: 25, pointsPerFrame: 4, with: ['frequency'] },
    };
  });

  return {
    key: `${entryId}:box`,
    name,
    info: { manufacturer: 'Nexum+', model: 'Virtual box', firmware: '1.0' },
    minCommandIntervalMs: 50,
    ...(playsAudio && { playsAudio }),
    attributes: [
      { key: 'battery', name: 'Battery', role: 'battery', kind: 'number', unit: '%', min: 0, max: 100 },
      { key: 'temperature', name: 'Temperature', role: 'temperature', kind: 'number', unit: '°C' },
      { key: 'charging', name: 'Charging', role: 'status', kind: 'boolean' },
      {
        key: 'activity',
        name: 'Activity',
        role: 'status',
        kind: 'choice',
        options: [
          { value: 'idle', label: 'Idle' },
          { value: 'running', label: 'Running' },
        ],
      },
    ],
    capabilities: [
      ...levels,
      {
        key: 'mode',
        name: 'Mode',
        kind: 'choice',
        role: 'mode',
        sensitivity: 'low',
        options: [
          { value: 'continuous', label: 'Continuous' },
          { value: 'pulse', label: 'Pulse' },
          { value: 'waves', label: 'Waves' },
        ],
        safeValue: null,
      },
      {
        key: 'frequency',
        name: 'Frequency',
        kind: 'number',
        role: 'frequency',
        sensitivity: 'low',
        when: { capability: 'mode', in: ['pulse', 'waves'] },
        min: 5,
        max: 200,
        step: 1,
        unit: 'Hz',
        safeValue: null,
      },
      {
        key: 'rotation',
        name: 'Rotation',
        kind: 'level',
        role: 'rotation',
        sensitivity: 'low',
        min: -100,
        max: 100,
        step: 5,
        unit: '%',
        safeValue: 0,
      },
      {
        key: 'stroke',
        name: 'Stroke',
        kind: 'position',
        role: 'stroke',
        sensitivity: 'low',
        min: 0,
        max: 100,
        step: 1,
        unit: '%',
        duration: { min: 100, max: 10_000, default: 500 },
        safeValue: null,
      },
      {
        key: 'light',
        name: 'Light',
        kind: 'toggle',
        role: 'light',
        sensitivity: 'none',
        safeValue: null,
      },
      ...(lock ? [LOCK] : []),
      {
        key: 'beep',
        name: 'Beep',
        kind: 'action',
        role: 'sound',
        sensitivity: 'none',
        duration: { min: 100, max: 5_000, default: 500 },
        safeValue: null,
      },
      {
        key: 'message',
        name: 'Message',
        kind: 'text',
        role: 'message',
        sensitivity: 'none',
        maxLength: 64,
        safeValue: null,
      },
    ],
    cards: [
      {
        type: 'blocks',
        key: 'outputs',
        name: 'Outputs',
        blocks: [
          { type: 'group', title: 'Channels', blocks: [{ type: 'capabilities', layout: 'row', capabilities: channelKeys(channels) }] },
          { type: 'capabilities', layout: 'row', capabilities: ['mode', 'frequency'] },
          { type: 'heading', text: 'Box' },
          { type: 'attributes', attributes: ['activity', 'battery', 'temperature'] },
          { type: 'text', text: 'Nothing here is real' },
        ],
      },
      { type: 'custom', key: 'dial' },
    ],
  };
}

const LOCK: Capability = {
  key: 'lock',
  name: 'Lock',
  kind: 'toggle',
  role: 'lock',
  sensitivity: 'critical',
  safeValue: false,
  limits: { maxActiveMs: null },
  linkLoss: 'keeps',
  isStopOptional: true,
};

export function describeSimulator(entryId: string, { name }: VirtualEntry): DeviceDescriptor {
  return {
    key: `${entryId}:simulator`,
    name: `${name} simulator`,
    info: { manufacturer: 'Nexum+', model: 'Simulator' },
    attributes: [
      {
        key: 'speaker',
        name: 'Speaker',
        role: 'status',
        kind: 'choice',
        options: [
          { value: 'silent', label: 'Silent' },
          { value: 'playing', label: 'Playing' },
        ],
      },
      { key: 'sounds', name: 'Sounds heard', role: 'other', kind: 'number', min: 0 },
      { key: 'sound_length', name: 'Length of the last sound', role: 'other', kind: 'number', unit: 's', min: 0 },
    ],
    capabilities: [
      { key: 'reachable', name: 'Reachable', kind: 'toggle', role: 'other', sensitivity: 'none', safeValue: null },
      {
        key: 'acknowledges',
        name: 'Acknowledges commands',
        kind: 'toggle',
        role: 'other',
        sensitivity: 'none',
        safeValue: null,
      },
      { key: 'refuses', name: 'Refuses commands', kind: 'toggle', role: 'other', sensitivity: 'none', safeValue: null },
      {
        key: 'turn_knob',
        name: 'Turn a knob on the box',
        kind: 'action',
        role: 'other',
        sensitivity: 'none',
        safeValue: null,
      },
      {
        key: 'change_battery',
        name: 'Change the battery',
        kind: 'action',
        role: 'other',
        sensitivity: 'none',
        safeValue: null,
        isPersonOnly: true,
      },
    ],
  };
}
