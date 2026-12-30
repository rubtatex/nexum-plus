import { cpus, freemem, totalmem } from 'node:os';
import type { StateStore } from '../state/state-store.ts';

export const HEALTH_TOPIC = 'system/health';

interface CpuSample {
  busy: number;
  total: number;
}

function sampleCpu(): CpuSample {
  let busy = 0;
  let total = 0;
  for (const { times } of cpus()) {
    const active = times.user + times.nice + times.sys + times.irq;
    busy += active;
    total += active + times.idle;
  }
  return { busy, total };
}

/** Values: cpuPercent (null until two samples exist), memory in bytes, uptime in seconds. */
export function defineHealthTopic(state: StateStore, periodMs = 1_000): void {
  state.define({
    name: HEALTH_TOPIC,
    permission: 'system.view',
    start: (writer) => {
      let previous: CpuSample | undefined;
      const collect = () => {
        const sample = sampleCpu();
        const elapsed = previous ? sample.total - previous.total : 0;
        const cpuPercent =
          previous && elapsed > 0 ? Math.round(((sample.busy - previous.busy) / elapsed) * 1000) / 10 : null;
        previous = sample;
        const memoryTotal = totalmem();
        writer.update({
          cpuPercent,
          memoryTotal,
          memoryUsed: memoryTotal - freemem(),
          processRss: process.memoryUsage.rss(),
          uptime: Math.floor(process.uptime()),
        });
      };
      collect();
      const timer = setInterval(collect, periodMs);
      return () => clearInterval(timer);
    },
  });
}
