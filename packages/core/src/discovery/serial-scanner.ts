import type { SerialHub } from '../transports/serial-hub.ts';
import type { Scanner } from './scanner.ts';

/** The system tells nothing when a port appears. On Linux each look costs a process. */
const INTERVAL_MS = 3_000;

/** USB devices with a serial port. Nothing is ever written to them. */
export function createSerialScanner(serial: SerialHub, intervalMs = INTERVAL_MS): Scanner {
  return {
    source: 'serial',
    start: async (report) => {
      let present = new Set<string>();
      let isActive = true;
      let timer: NodeJS.Timeout | undefined;
      const look = async () => {
        const found = new Set<string>();
        for (const { path, vendorId, productId, serialNumber, manufacturer } of await serial.list()) {
          // Without them nothing could be recognised.
          if (!vendorId || !productId) continue;
          const key = [vendorId, productId, serialNumber ?? path].join(':');
          found.add(key);
          report.found({
            key,
            name: manufacturer ? `${manufacturer} (${path})` : path,
            properties: {
              path,
              vendorId,
              productId,
              ...(serialNumber && { serialNumber }),
              ...(manufacturer && { manufacturer }),
            },
          });
        }
        for (const key of present) if (!found.has(key)) report.lost(key);
        present = found;
      };
      const lookAgain = () => {
        timer = setTimeout(() => {
          look().then(() => {
            if (isActive) lookAgain();
          }, report.failed);
        }, intervalMs);
      };
      await look();
      lookAgain();
      return () => {
        isActive = false;
        clearTimeout(timer);
      };
    },
  };
}
