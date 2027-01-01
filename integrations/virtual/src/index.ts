import { defineIntegration } from '@nexumplus/sdk';
import { describeBox, describeSimulator } from './descriptors.ts';
import { parseEntry } from './entry.ts';
import { VirtualFlow } from './flow.ts';
import { beep } from './beep.ts';
import { VirtualBox } from './virtual-box.ts';
import { VirtualSpeaker } from './virtual-speaker.ts';

/**
 * Two devices per entry: the simulated box, and the simulator that plays the part of its battery,
 * its cable and its firmware. The simulator is always reachable, so it can bring the box back. It also tells what the
 * virtual speaker heard, an audio output that makes no sound; the box beeps wherever its sounds are to be heard.
 */
export default defineIntegration({
  createFlow: (context) => new VirtualFlow(context),
  parseEntry,
  setup: ({ id, data, addDevice, audio }) => {
    const box = new VirtualBox(data);

    const boxHandle = addDevice(describeBox(id, data, audio !== undefined), {
      send: async (command) => {
        const delivery = await box.receive(command);
        if (command.capability === 'beep') audio?.play(boxHandle, beep(command.durationMs));
        return delivery;
      },
      play: (frame) => box.play(frame),
      stop: ({ keep }) => box.stop(keep),
      watch: () => box.measure((attributes) => boxHandle.report({ attributes })),
    });
    const connect = () => boxHandle.setAvailable(box.read());

    const simulator = addDevice(describeSimulator(id, data), {
      send: async ({ capability, value }) => {
        if (capability === 'reachable') {
          box.setReachable(value === true);
          if (value === true) connect();
          else boxHandle.setUnavailable();
        } else if (capability === 'acknowledges') {
          box.acknowledges = value === true;
        } else if (capability === 'refuses') {
          box.refuses = value === true;
        } else if (capability === 'change_battery') {
          boxHandle.report({ attributes: box.changeBattery() });
        } else {
          boxHandle.report({ capabilities: box.turnKnob() });
        }
        return 'confirmed';
      },
    });

    const speaker = new VirtualSpeaker((attributes) => simulator.report({ attributes }));
    audio?.addOutput({ key: 'speaker', name: 'Virtual speaker', play: (sound) => speaker.play(sound) });

    connect();
    simulator.setAvailable({ attributes: speaker.read(), capabilities: { reachable: true, acknowledges: true, refuses: false } });
    return () => box.setReachable(false);
  },
});
