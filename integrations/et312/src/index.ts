import { defineIntegration, keepConnected, TransportError } from '@nexumplus/sdk';
import { Et312Box } from './box.ts';
import { describeBox } from './descriptor.ts';
import { parseEntry, toData } from './entry.ts';
import { Et312Flow } from './flow.ts';
import { Et312Link } from './link.ts';
import { ADDRESS, SETTINGS } from './protocol.ts';

const POLL_MS = 1_000;
/** The adapter stays there when the box is turned off: only asking tells. */
const PRESENCE_MS = 10_000;
/** Trying costs nothing to anybody, and the box may still be running. */
const MAX_RETRY_MS = 10_000;

export default defineIntegration({
  createFlow: (context) => new Et312Flow(context),
  parseEntry,
  setup: ({ id, data, serial, signal, log, addDevice, saveData }) => {
    let link: Et312Link | undefined;
    let box: Et312Box | undefined;
    // The key is forgotten at the end of each session, so none is expected first, unless the link was just lost.
    let keys = [0, data.key];
    let exchange: Promise<void> | undefined;

    const requireBox = () => {
      if (!box) throw new TransportError('closed', 'Not connected');
      return box;
    };
    const device = addDevice(describeBox(id), {
      send: async (command) => requireBox().send(command),
      stop: async () => requireBox().stop(),
      watch: () => {
        let isOver = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const poll = async () => {
          try {
            const values = await box?.read();
            if (values && !isOver) device.report(values);
          } catch (error) {
            // The link closes by itself when the box no longer answers.
            log.debug({ err: error }, 'values not read');
          }
          if (!isOver) timer = setTimeout(() => void poll(), POLL_MS);
        };
        void poll();
        return () => {
          isOver = true;
          clearTimeout(timer);
        };
      },
    });

    /** A box whose key is lost must be turned off: it is kept at once, or given back when it no longer can be. */
    const agreeOnKey = async (opened: Et312Link) => {
      saveData(toData({ ...data, key: await opened.exchangeKey() }));
      if (signal.aborted) await opened.forgetKey();
      signal.throwIfAborted();
    };

    void keepConnected({
      signal,
      maxDelayMs: MAX_RETRY_MS,
      onError: (error) => log.warn({ err: error }, 'ET-312 unreachable'),
      connect: async () => {
        const connection = await serial.open(data.port, SETTINGS);
        const opened = new Et312Link(connection);
        try {
          await opened.open(keys);
          signal.throwIfAborted();
          if (opened.key === 0) await (exchange = agreeOnKey(opened));
          keys = [opened.key, 0];
          const reached = new Et312Box(opened, device);
          const firmware = await reached.readFirmware();
          const values = await reached.read();
          device.setInfo({ firmware });
          link = opened;
          box = reached;
          device.setAvailable(values);
        } catch (error) {
          await connection.close();
          throw error;
        }

        const presence = setInterval(() => void opened.read(ADDRESS.model).catch(() => {}), PRESENCE_MS);
        const closed = connection.closed.then((error) => {
          clearInterval(presence);
          link = undefined;
          box = undefined;
          device.setUnavailable();
          return error ?? opened.failure;
        });
        return { closed };
      },
    });

    // The levels are at 0 and the knobs stay disabled: enabling them would bring the output back at once.
    return async () => {
      await exchange?.catch(() => {});
      await link?.forgetKey().catch((error: unknown) => log.warn({ err: error }, 'key not given back'));
    };
  },
});
