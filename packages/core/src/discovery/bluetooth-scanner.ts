import type { BluetoothHub } from '../transports/bluetooth-hub.ts';
import type { Scanner } from './scanner.ts';

/** Bluetooth devices in range, each reported again only when it says something new. */
export function createBluetoothScanner(bluetooth: BluetoothHub): Scanner {
  return {
    source: 'bluetooth',
    start: (report) => {
      const known = new Map<string, string>();
      return bluetooth.watch(({ id, name, services, manufacturer }) => {
        const said = [name, manufacturer?.id, ...services].join('\n');
        if (known.get(id) === said) return;
        known.set(id, said);
        report.found({
          key: id,
          name: name ?? '',
          properties: {
            ...(name && { name }),
            service: services,
            ...(manufacturer && { manufacturerId: manufacturer.id }),
          },
        });
      }, report.failed);
    },
  };
}
