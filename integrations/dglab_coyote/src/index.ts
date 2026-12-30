import { defineIntegration, keepConnected } from '@nexumplus/sdk';
import { CoyoteBox } from './box.ts';
import { describeCoyote } from './descriptors.ts';
import { parseEntry } from './entry.ts';
import { CoyoteFlow } from './flow.ts';
import { readFirmware, toLink } from './generations.ts';

export default defineIntegration({
  createFlow: (context) => new CoyoteFlow(context),
  parseEntry,
  setup: ({ bluetooth, data, signal, log, addDevice }) => {
    const box = new CoyoteBox({
      report: (values) => device.report(values),
      onError: (error) => log.warn({ err: error }, 'frame not sent'),
    });
    const device = addDevice(describeCoyote(data), {
      send: (command) => box.receive(command),
      play: (frame) => box.play(frame),
      stop: () => box.stop(),
      setCeilings: ({ channel_a: a = 0, channel_b: b = 0 }) => box.setCeilings({ a, b }),
    });

    void keepConnected({
      signal,
      connect: async () => {
        const connection = await bluetooth.connect(data.id);
        try {
          const link = toLink(connection, data.generation);
          await box.attach(link);
          const battery = await link.readBattery();
          const firmware = await readFirmware(connection);
          if (firmware) device.setInfo({ firmware });
          device.setAvailable({ attributes: { battery }, capabilities: box.read() });
        } catch (error) {
          box.detach();
          await connection.close();
          throw error;
        }
        void connection.closed.then(() => {
          box.detach();
          device.setUnavailable();
        });
        return connection;
      },
      onError: (error) => log.warn({ err: error }, 'Coyote unreachable'),
    });
    return () => box.detach();
  },
});
