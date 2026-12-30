// What `history-samples.mjs` and `history-measures.mjs` fill a file with.
import { HistoryFile } from '../packages/core/src/history/history-file.ts';
import { DAY, FINE_MS, HOUR, MINUTE, SECOND } from '../packages/core/src/history/model.ts';

/** Ten of each, on four devices: twenty curves that move. */
export const INVENTED = ['one', 'two', 'three', 'four'].map((id) => ({
  id,
  name: `Box ${id}`,
  attributes: ['battery', 'temperature'].map((key) => ({ key, name: key, kind: 'number', unit: null, min: 0, max: 100 })),
  capabilities: ['channel_a', 'channel_b', 'channel_c'].map((key) => ({ key, name: key, kind: 'level', unit: '%', min: 0, max: 100 })),
}));

const EMPTY = {
  durationMs: null, limitedCount: 0, limitedBy: null, requested: null, failedCount: 0, patternPoints: null, patternLoop: null, patternWith: null,
  by: 'account', accountId: '3f0c1f0e-7c1e-4a38-9f3e-2b6f5d1f6a10', accountName: 'Sample account', tokenId: null, tokenName: null,
  byAutomationId: null, byAutomationName: null, trigger: null, automationId: null, automationName: null, run: null, outcome: 'accepted', code: null,
};
const NOTHING = { deviceId: null, deviceName: null, capability: null, capabilityName: null, unit: null, first: null, last: null, lowest: null, highest: null };

/** Uses the same code as the server. Always gives the same data for the same time. */
export function fillHistory(path, { devices, days, hours, now = Date.now(), maxBytes = 200 * 1024 * 1024 }) {
  let seed = 1;
  const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
  const file = new HistoryFile(path, { maxBytes });
  file.open();
  const targets = devices.flatMap((device) =>
    [
      ...(device.attributes ?? []).filter(({ kind }) => kind === 'number').map((item) => ['attribute', item]),
      ...(device.capabilities ?? []).filter(({ kind }) => ['level', 'position', 'number', 'toggle'].includes(kind)).map((item) => ['capability', item]),
    ].map(([source, { key, name, kind, unit = null, min = 0, max = kind === 'toggle' ? 1 : 100 }]) => ({
      device, source, key, value: min, min, max, kind, unit, name,
    })),
  );
  let id = 0;
  let points = 0;
  const start = Math.floor((now - days * DAY) / DAY) * DAY + DAY;
  for (let day = start; day < now; day += DAY) {
    const from = day + (24 - hours) * HOUR;
    const to = Math.min(day + DAY, now);
    if (from >= to) continue;
    // Drawn every ten seconds of use.
    const curves = targets.map((target) => {
      const { device, source, key, name, kind, unit, min, max } = target;
      const drawn = [];
      for (let at = from; at + FINE_MS <= to; at += FINE_MS) {
        const step = kind === 'toggle' ? (random() > 0.95 ? 1 - target.value : target.value) : Math.min(max, Math.max(min, target.value + (random() - 0.5) * (max - min) * 0.1));
        const [low, high] = [Math.min(step, target.value), Math.max(step, target.value)];
        drawn.push({ at, lowest: low, highest: high, mean: (low + high) / 2, last: at + 2 * FINE_MS > to ? null : step });
        target.value = step;
      }
      points += drawn.length;
      return { series: { device: device.id, source, key, name, kind, unit, min, max }, points: drawn, isInterrupted: false };
    });
    const lines = [];
    const driven = targets.filter(({ source }) => source === 'capability');
    const add = (at, until, about) => lines.push({ ...EMPTY, ...NOTHING, id: (id += 1), at, until, count: 1, ...about });
    let run = null;
    for (let at = from; at < to; at += 15 * SECOND + random() * 15 * SECOND) {
      const turn = Math.floor((at - from) / (20 * MINUTE));
      if (turn % 2 === 1 && !run) {
        run = `${id}-run`;
        add(at, at, { kind: 'automation_started', automationId: 'evening', automationName: 'Evening', run, outcome: null });
      } else if (turn % 2 === 0 && run) {
        add(at, at, { kind: 'automation_ended', automationId: 'evening', automationName: 'Evening', run, by: null, accountId: null, accountName: null, outcome: 'completed' });
        run = null;
      }
      if (driven.length === 0) continue;
      const { device, key, name, unit, min, max } = driven[Math.floor(random() * driven.length)];
      const values = [random(), random()].map((share) => Math.round(min + share * (max - min)));
      const isRefused = random() > 0.97;
      add(at, Math.min(at + random() * 15 * SECOND, to), {
        kind: 'command', deviceId: device.id, deviceName: device.name, capability: key, capabilityName: name, unit,
        first: values[0], last: values[1], lowest: Math.min(...values), highest: Math.max(...values), count: 1 + Math.floor(random() * 40),
        ...(run && { by: 'automation', byAutomationId: 'evening', byAutomationName: 'Evening', automationId: 'evening', automationName: 'Evening', run }),
        ...(isRefused && { outcome: 'refused', code: 'general_stop_active' }),
      });
    }
    for (const line of lines) Object.assign(line, { at: Math.round(line.at), until: Math.round(line.until) });
    file.write({ lines, curves });
    // As the server does, hour after hour.
    for (let pass = 0; pass < 3; pass += 1) {
      const steps = file.tidy({ now: to, keepMs: 400 * DAY, isWhole: false });
      while (!steps.next().done);
    }
  }
  const { bytes } = file.status();
  file.close();
  return { lines: id, pointsDrawn: points, curves: targets.length, megabytes: Number((bytes / 1e6).toFixed(1)) };
}
