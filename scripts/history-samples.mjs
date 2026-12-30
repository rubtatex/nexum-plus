// Fills the history file of a server that is stopped, as if it had been used for a while: see "Trying it with a lot of
// data" in docs/architecture.md. What it draws belongs to the devices the server knows, so add them first.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fillHistory, INVENTED } from './history-data.mjs';

const [folder, days = '30', hours = '4'] = process.argv.slice(2);
if (!folder || !(days > 0) || !(hours > 0 && hours <= 24)) {
  console.error('Usage: node scripts/history-samples.mjs <data folder> [days, 30] [hours of use a day, 4]');
  process.exit(1);
}
const path = join(resolve(folder), 'history.db');
if (existsSync(path)) {
  console.error(`${path} exists already: remove it first`);
  process.exit(1);
}
const main = join(resolve(folder), 'nexum.db');
let devices = INVENTED;
if (existsSync(main)) {
  const db = new DatabaseSync(main, { readOnly: true });
  devices = db.prepare('SELECT id, name, descriptor FROM devices').all().map(({ id, name, descriptor }) => ({ id, name, ...JSON.parse(descriptor) }));
  db.close();
}
if (devices.length === 0) {
  console.error('This server has no device: add one first');
  process.exit(1);
}
if (devices === INVENTED) console.log('No server here: the devices are invented, and a server would remove their curves when it starts');
console.log(fillHistory(path, { devices, days: Number(days), hours: Number(hours) }));
