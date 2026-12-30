import { defineIntegration, keepConnected, TransportError } from '@nexumplus/sdk';
import { announce, Component } from './component.ts';
import { describeComponent, toDescriptor } from './description.ts';
import { parseEntry, toData } from './entry.ts';
import { ComponentFlow } from './flow.ts';
import { SETTINGS } from './protocol.ts';

/** From the end of the previous one. */
const POLL_MS = 100;

/** One component per entry, described by what it says of itself. */
export default defineIntegration({
  createFlow: (context) => new ComponentFlow(context),
  parseEntry,
  setup: ({ id, data, serial, signal, log, addDevice, saveData }) => {
    let { announcement } = data;
    let description = describeComponent(announcement);
    let component: Component | undefined;

    const requireComponent = () => {
      if (!component) throw new TransportError('closed', 'Not connected');
      return component;
    };
    const device = addDevice(toDescriptor(id, description), {
      send: async (command) => requireComponent().send(command),
      stop: async ({ safeValues }) => requireComponent().stop(safeValues),
      watch: () => {
        let isOver = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const poll = async () => {
          try {
            const values = await component?.read();
            if (values && !isOver) device.report(values);
          } catch (error) {
            // The connection closes by itself when the component no longer answers.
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

    void keepConnected({
      signal,
      onError: (error) => log.warn({ err: error }, 'component unreachable'),
      connect: async () => {
        const connection = await serial.open(data.port, SETTINGS);
        let opened: Component;
        try {
          const { lines, announcement: received } = await announce(connection, data.port);
          const found = describeComponent(received);
          const { type } = found.introduction;
          // Its limits were chosen for another one.
          if (type !== description.introduction.type) throw new Error(`Another component is plugged in: "${type}"`);
          if (JSON.stringify(received) !== JSON.stringify(announcement)) {
            device.describe(toDescriptor(id, found));
            saveData(toData({ port: data.port, announcement: received }));
            announcement = received;
            description = found;
          }
          opened = new Component(connection, lines, found, (values) => device.report(values));
          const values = await opened.read();
          component = opened;
          device.setAvailable(values);
        } catch (error) {
          await connection.close();
          throw error;
        }
        const closed = connection.closed.then((error) => {
          component = undefined;
          device.setUnavailable();
          return error ?? opened.failure;
        });
        return { closed };
      },
    });
  },
});
