// What recording costs on this machine: per command, on the disk, to read, in memory. Everything is written to the folder
// given, which is made. Takes about a minute on a PC.
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Clock } from '../packages/core/src/history/clock.ts';
import { CurveRecorder } from '../packages/core/src/history/curve-recorder.ts';
import { FileThread } from '../packages/core/src/history/file-thread.ts';
import { HistoryFile } from '../packages/core/src/history/history-file.ts';
import { LogRecorder } from '../packages/core/src/history/log-recorder.ts';
import { DAY, HOUR, SECOND } from '../packages/core/src/history/model.ts';
import { fillHistory, INVENTED } from './history-data.mjs';

const [given] = process.argv.slice(2);
if (!given) {
  console.error('Usage: node --expose-gc scripts/history-measures.mjs <folder>');
  process.exit(1);
}
const folder = join(resolve(given), 'measures');
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });

const realNow = performance.now.bind(performance);
const realDate = Date.now;
const round = (value, digits = 2) => Number(value.toFixed(digits));

const auth = { user: { id: 'u', displayName: 'Someone' }, credential: { kind: 'session', id: 's' }, tokenName: null };
const devices = INVENTED.map(({ id, name, ...descriptor }) => ({
  id, name, descriptor, findCapability: (key) => descriptor.capabilities.find((item) => item.key === key),
}));
const registry = { find: (id) => devices.find((device) => device.id === id) };

function recorders() {
  const curves = new CurveRecorder(new Clock((jump) => curves.jump(jump, Date.now())), () => {});
  const lines = new LogRecorder({ clock: new Clock(() => {}), devices: registry, nameOfAutomation: () => 'Evening', onWaiting: () => {}, onLine: () => {} });
  return { lines, curves };
}
function send({ lines, curves }, device, capability, value, automation) {
  lines.onAccepted({ device: device.id, capability, requested: value, applied: value, limitedBy: null, durationMs: null, automation }, { kind: 'command', auth });
  curves.note(device, 'capability', capability, value);
}

function costPerCommand() {
  const recorder = recorders();
  const run = (count) => {
    const start = realNow();
    for (let index = 0; index < count; index += 1) send(recorder, devices[index & 3], 'channel_a', index % 100, undefined);
    return ((realNow() - start) / count) * 1_000;
  };
  run(100_000);
  return round(run(500_000), 3);
}

/** Time is told, not waited for. `write` follows the rhythm of `history.ts`. */
function simulate(name, durationMs, stepMs, onStep) {
  const path = join(folder, `${name}.db`);
  const file = new HistoryFile(path, { maxBytes: 200 * 1024 * 1024 });
  file.open();
  let elapsed = 0;
  const origin = Date.UTC(2026, 11, 1);
  performance.now = () => elapsed;
  Date.now = () => origin + elapsed;
  const recorder = recorders();
  // Emptied after each write: what it then holds is what that write wrote.
  const watcher = new DatabaseSync(path);
  const frames = () => watcher.prepare('PRAGMA wal_checkpoint(PASSIVE)').get().log;
  frames();
  const total = { writes: 0, pages: 0, lines: 0, points: 0 };
  const write = (withCurves, isEnd = false) => {
    const lines = recorder.lines.takeWaiting();
    const curves = withCurves ? recorder.curves.takeWaiting(isEnd) : [];
    if (lines.length + curves.length === 0) return;
    file.write({ lines, curves });
    recorder.lines.finish(true);
    recorder.curves.finish(true);
    total.writes += 1;
    total.pages += frames();
    total.lines += lines.length;
    for (const { points } of curves) total.points += points.length;
  };
  for (; elapsed < durationMs; elapsed += stepMs) {
    onStep(recorder, elapsed / stepMs);
    if (elapsed % SECOND === 0) recorder.lines.settle();
    if (elapsed % (300 * SECOND) === 0) write(true);
    else if (elapsed % (10 * SECOND) === 0) write(false);
  }
  recorder.lines.settle(true);
  write(true, true);
  performance.now = realNow;
  Date.now = realDate;
  watcher.close();
  const { bytes } = file.status();
  file.close();
  return {
    ...total,
    journalMB: round((total.pages * 4_120) / 1e6),
    // Each page goes to the file as well, at most as many times.
    atMostMB: round((total.pages * (4_120 + 4_096)) / 1e6),
    fileMB: round(bytes / 1e6),
  };
}

async function reading() {
  const path = join(folder, 'full.db');
  const filled = fillHistory(path, { devices: INVENTED, days: 30, hours: 24 });
  globalThis.gc?.();
  const before = process.memoryUsage().rss;
  const thread = new FileThread({ path, maxBytes: 200 * 1024 * 1024 }, () => {});
  const timed = async (work, times = 20) => {
    const all = [];
    for (let index = 0; index < times; index += 1) {
      const start = realNow();
      await work();
      all.push(realNow() - start);
    }
    all.sort((a, b) => a - b);
    return { medianMs: round(all[times >> 1]), longestMs: round(all.at(-1)) };
  };
  const now = Date.now();
  const points = (days, count) => () =>
    thread.ask('readPoints', { series: { device: 'one', source: 'capability', key: 'channel_a' }, from: now - days * DAY, to: now, count, now, waiting: [] });
  const result = {
    filled,
    opening: await timed(() => thread.ask('open', {}), 1),
    curveOf30Days: await timed(points(30, 300)),
    curveOf30DaysAt2000: await timed(points(30, 2_000)),
    curveOfADay: await timed(points(1, 300)),
    firstPage: await timed(() => thread.ask('readLines', { limit: 50 })),
    pageOfOneDevice: await timed(() => thread.ask('readLines', { limit: 50, device: 'two' })),
    pageOfAnAutomation: await timed(() => thread.ask('readLines', { limit: 50, automation: 'evening' })),
    pageOf30DaysAgo: await timed(() => thread.ask('readLines', { limit: 50, to: now - 29 * DAY })),
    pageWithNothing: await timed(() => thread.ask('readLines', { limit: 50, token: 'nobody' })),
    aDayTooOld: await timed(() => thread.ask('tidy', { now, keepMs: 28 * DAY, isWhole: false }), 1),
    nothingTooOld: await timed(() => thread.ask('tidy', { now, keepMs: 400 * DAY, isWhole: false })),
  };
  globalThis.gc?.();
  const threadMB = round((process.memoryUsage().rss - before) / 1e6, 1);
  await thread.end(5_000);
  return { ...result, threadMB };
}

function memoryOfRecorders() {
  globalThis.gc?.();
  const before = process.memoryUsage().heapUsed;
  const recorder = recorders();
  for (let index = 0; index < 4; index += 1) for (const { key } of INVENTED[0].capabilities) send(recorder, devices[index], key, 5);
  globalThis.gc?.();
  return round((process.memoryUsage().heapUsed - before) / 1e3, 1);
}

console.log(JSON.stringify({
  machine: `${process.version} ${process.platform} ${process.arch}`,
  microsecondsPerCommand: costPerCommand(),
  recordersKB: memoryOfRecorders(),
  automationForAnHour: simulate('automation', HOUR, 100, (recorder, step) => {
    const automation = { id: 'evening', run: 'r' };
    send(recorder, devices[0], 'channel_a', step % 100, automation);
    send(recorder, devices[0], 'channel_b', (step * 3) % 100, automation);
  }),
  twentyCurvesForADay: simulate('curves', DAY, SECOND, ({ curves }, step) => {
    for (const device of devices) {
      for (const { key } of device.descriptor.attributes) curves.note(device, 'attribute', key, (step * 7) % 100);
      for (const { key } of device.descriptor.capabilities) curves.note(device, 'capability', key, (step * 3) % 100);
    }
  }),
  reading: await reading(),
}, null, 2));
