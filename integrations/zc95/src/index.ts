import { defineIntegration, keepConnected } from '@nexumplus/sdk';
import { BoxLink } from './box-link.ts';
import { Box } from './box.ts';
import { describeBox } from './descriptor.ts';
import { parseEntry, toEntryData } from './entry.ts';
import { BoxFlow } from './flow.ts';
import { toJson } from './patterns.ts';
import { SETTINGS } from './protocol.ts';

export default defineIntegration({
  createFlow: (context) => new BoxFlow(context),
  parseEntry,
  setup: ({ id, data, serial, signal, log, addDevice, saveData }) => {
    const identity = { key: data.serialNumber ?? `${id}:box`, serialNumber: data.serialNumber };
    let { patterns } = data;
    const description = describeBox(identity, patterns);
    const box = new Box(log, description);
    box.handle = addDevice(description.descriptor, {
      send: (command) => box.send(command),
      stop: () => box.stop(),
    });

    void keepConnected({
      signal,
      maxDelayMs: 10_000,
      connect: async () => {
        const connection = await serial.open(data.port, SETTINGS);
        try {
          const link = new BoxLink(connection, (message) => box.receive(message));
          const { firmware, serialNumber } = await link.identify();
          if (data.serialNumber !== undefined && serialNumber !== undefined && serialNumber !== data.serialNumber) {
            throw new Error('Another ZC95 is plugged in there');
          }
          const found = await link.readPatterns();
          if (JSON.stringify(toJson(found)) !== JSON.stringify(toJson(patterns))) {
            patterns = found;
            saveData(toEntryData({ ...data, patterns }));
          }
          const current = describeBox(identity, found);
          box.handle.describe({ ...current.descriptor, info: { ...current.descriptor.info, firmware } });
          box.connect(connection, link, current);
        } catch (error) {
          await connection.close();
          throw error;
        }
        void connection.closed.then(() => {
          box.disconnect();
          if (!signal.aborted) log.warn('ZC95 lost');
        });
        return connection;
      },
      onError: (error) => log.warn({ err: error }, 'ZC95 unreachable'),
    });
    // Nothing runs any more.
    return () => box.disconnect();
  },
});
