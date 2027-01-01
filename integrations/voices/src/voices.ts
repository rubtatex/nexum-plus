import { defineIntegration, type Delivery } from '@nexumplus/sdk';
import { describeVoice } from './descriptor.ts';
import { prepareEngine, toSpokenText } from './engines.ts';
import { parseEntry, serializeEntry } from './entry.ts';
import { VoiceFlow } from './flow.ts';
import { Speaker } from './speaker.ts';
import type { System } from './system.ts';

/** A slider that moves must not write to the disk each time. */
const SAVE_DELAY_MS = 1_000;

/** One device per voice. A new text replaces the one being said. */
export function createVoices(system: System) {
  return defineIntegration({
    createFlow: (context) => new VoiceFlow(context, system),
    parseEntry,
    setup: async ({ id, data, log, addDevice, saveData, audio }) => {
      if (!audio) throw new Error('This server is too old to play sounds');
      const { volume, rate } = data;
      const settings = { volume, rate };
      let saving: NodeJS.Timeout | undefined;
      /** Texts about to replace the one being said: its end says nothing about them. */
      let starting = 0;

      const speaker = new Speaker(system, await prepareEngine(system, data.voice), {
        play: (sound) => audio.play(device, sound),
        onStart: () => device.report({ attributes: { status: 'speaking' } }),
        onEnd: (error) => {
          if (error) log.warn({ err: error }, 'could not speak to the end');
          device.report({
            attributes: { status: error ? 'failed' : 'silent' },
            ...(starting === 0 && { capabilities: { speech: '' } }),
          });
        },
      });
      const silence = async (): Promise<Delivery> => {
        await speaker.silence();
        return 'confirmed';
      };

      const device = addDevice(describeVoice(id, data), {
        send: async ({ capability, value }) => {
          if (capability === 'volume' || capability === 'rate') {
            settings[capability] = Number(value);
            clearTimeout(saving);
            saving = setTimeout(() => saveData(serializeEntry({ ...data, ...settings })), SAVE_DELAY_MS);
            return 'confirmed';
          }
          const text = capability === 'speech' ? toSpokenText(String(value)) : '';
          if (text === '') return silence();
          starting += 1;
          try {
            await speaker.speak(text, settings);
          } catch (error) {
            device.report({ capabilities: { speech: '' } });
            throw error;
          } finally {
            starting -= 1;
          }
          // Nobody can tell whether it is heard.
          return 'sent';
        },
        stop: silence,
      });
      device.setAvailable({ attributes: { status: 'silent' }, capabilities: { speech: '', ...settings } });

      return async () => {
        clearTimeout(saving);
        await speaker.silence();
      };
    },
  });
}
