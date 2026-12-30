import type { Scanner } from './scanner.ts';

/** Announces one device that does not exist, claimed by the virtual integration. */
export const demoScanner: Scanner = {
  source: 'demo',
  start: (report) => {
    report.found({ key: 'virtual-1', name: 'Demo box', properties: { model: 'virtual-box' } });
    return () => {};
  },
};
