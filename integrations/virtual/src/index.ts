import { defineIntegration } from '@nexumplus/sdk';
import { describeBox, describeSimulator } from './descriptors.ts';
import { parseEntry } from './entry.ts';
import { VirtualFlow } from './flow.ts';
import { VirtualBox } from './virtual-box.ts';

/**
 * Two devices per entry: the simulated box, and the simulator that plays the part of its battery,
 * its cable and its firmware. The simulator is always reachable, so it can bring the box back.
 */
export default defineIntegration({
  createFlow: (context) => new VirtualFlow(context),
  parseEntry,
  setup: ({ id, data, addDevice }) => {
    const box = new VirtualBox(data);

    const boxHandle = addDevice(describeBox(id, data), {
      send: (command) => box.receive(command),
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
        } else {
          boxHandle.report({ capabilities: box.turnKnob() });
        }
        return 'confirmed';
      },
    });

    connect();
    simulator.setAvailable({ capabilities: { reachable: true, acknowledges: true, refuses: false } });
    return () => box.setReachable(false);
  },
});
