import type { DeviceDescriptor } from '@nexumplus/sdk';
import { RATE, VOLUME, type VoiceEntry } from './entry.ts';

export const MAX_TEXT_LENGTH = 500;

export function describeVoice(entryId: string, { name, voice }: VoiceEntry): DeviceDescriptor {
  return {
    key: entryId,
    name,
    playsAudio: true,
    info: { model: voice.engine === 'piper' ? 'Piper' : 'eSpeak NG' },
    attributes: [
      {
        key: 'status',
        name: 'Status',
        role: 'status',
        kind: 'choice',
        options: [
          { value: 'silent', label: 'Silent' },
          { value: 'speaking', label: 'Speaking' },
          { value: 'failed', label: 'Could not speak' },
        ],
      },
    ],
    capabilities: [
      {
        key: 'speech',
        name: 'Text to say',
        kind: 'text',
        role: 'speech',
        sensitivity: 'none',
        maxLength: MAX_TEXT_LENGTH,
        safeValue: '',
      },
      {
        key: 'stop_speaking',
        name: 'Stop speaking',
        kind: 'action',
        role: 'speech',
        sensitivity: 'none',
        safeValue: null,
      },
      {
        key: 'volume',
        name: 'Volume',
        kind: 'number',
        role: 'sound',
        sensitivity: 'none',
        min: VOLUME.min,
        max: VOLUME.max,
        step: VOLUME.step,
        unit: '%',
        safeValue: null,
      },
      {
        key: 'rate',
        name: 'Speed',
        kind: 'number',
        role: 'speed',
        sensitivity: 'none',
        min: RATE.min,
        max: RATE.max,
        step: RATE.step,
        unit: '%',
        safeValue: null,
      },
    ],
  };
}
