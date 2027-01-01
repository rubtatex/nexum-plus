import { defineIntegration, keepConnected } from '@nexumplus/sdk';
import { BoxLink } from './box-link.ts';
import { Box } from './box.ts';
import { describeBox } from './descriptor.ts';
import { parseEntry } from './entry.ts';
import { BoxFlow } from './flow.ts';
import { SETTINGS } from './protocol.ts';

export default defineIntegration({
  createFlow: (context) => new BoxFlow(context),
  parseEntry,
  setup: ({ id, data, serial, signal, log, addDevice }) => {
    const box = new Box();
    box.handle = addDevice(describeBox(id), {
      send: (command) => box.send(command),
      stop: () => box.stop(),
      watch: () => box.watch(),
    });

    void keepConnected({
      signal,
      maxDelayMs: 10_000,
      connect: async () => {
        const connection = await serial.open(data.port, SETTINGS);
        try {
          const link = new BoxLink(connection);
          box.connect(connection, link, await link.identify());
        } catch (error) {
          await connection.close();
          throw error;
        }
        void connection.closed.then(() => {
          box.disconnect();
          if (!signal.aborted) log.warn('2B lost');
        });
        return connection;
      },
      onError: (error) => log.warn({ err: error }, '2B unreachable'),
    });
    // Outputs are already at zero: the server calls `stop` first.
    return () => box.disconnect();
  },
});
