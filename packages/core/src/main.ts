import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pino } from 'pino';
import { SYSTEM_AUDIO } from './audio/system.ts';
import { loadConfig, type Config } from './config.ts';
import { createServer } from './server.ts';
import { openMdns } from './discovery/mdns-scanner.ts';
import { createNetworkNameSystem } from './system/network-name.ts';
import { openSqliteStorage } from './storage/sqlite.ts';
import { SystemBluetooth } from './transports/system-bluetooth.ts';
import { systemSerial } from './transports/system-serial.ts';
import { Installation, noteFailedStart } from './update/installation.ts';
import { VERSION } from './version.ts';

const SHUTDOWN_TIMEOUT_MS = 5_000;
/** The data is saved before the version changes. */
const CHANGE_TIMEOUT_MS = 120_000;
/** `src/` and `dist/` sit at the same depth. */
const PROGRAM_PATH = fileURLToPath(new URL('../../..', import.meta.url));

const config = readConfig();
const log = pino({ level: config.logLevel });

try {
  mkdirSync(config.dataPath, { recursive: true, mode: 0o700 });
  const storage = openSqliteStorage(join(config.dataPath, 'nexum.db'));
  const { versionsPath, dataPath, layout, updateRepository: repository } = config;
  const installation = versionsPath === null ? undefined : Installation.find({ versionsPath, dataPath, programPath: PROGRAM_PATH, version: VERSION, layout, log });
  const { app, update, history } = await createServer({
    storage,
    log,
    allowedHosts: config.allowedHosts,
    store: { path: join(config.dataPath, 'integrations'), github: config.github, index: config.storeIndex },
    update: { repository, installation, dataPath, restart: () => stop('change of version') },
    history: { path: join(config.dataPath, 'history.db') },
    hardware: { serial: systemSerial, bluetooth: new SystemBluetooth(), mdns: openMdns },
    audio: { system: SYSTEM_AUDIO },
    networkName: createNetworkNameSystem(),
    scanners: config.demo ? [(await import('./discovery/demo-scanner.ts')).demoScanner] : [],
  });

  if (config.fakeGitHub !== null) {
    log.warn({ address: config.fakeGitHub }, 'NEXUM_DEV_GITHUB is set: the store and the updates ask this address and never GitHub');
  }

  let isStopping = false;
  const stop = (signal: string) => {
    if (isStopping) return;
    isStopping = true;
    log.info({ signal }, 'stopping');
    setTimeout(
      () => {
        log.error('could not stop cleanly in time');
        update.giveUp();
        process.exit(1);
      },
      update.isPlanned ? CHANGE_TIMEOUT_MS : SHUTDOWN_TIMEOUT_MS,
    ).unref();
    app
      .close()
      .then(() => update.commit())
      .then(() => {
        storage.close();
        log.info('stopped');
        // Bluetooth keeps a thread for its socket, which nothing closes: without this the process would wait for the delay above and
        // end as a failure, although everything is stopped and saved.
        process.exit(process.exitCode ?? 0);
      })
      .catch((error: unknown) => {
        log.error({ err: error }, 'error while stopping');
        process.exitCode = 1;
      });
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  // Integrations run in this process: a bug in one of them must not leave devices running.
  process.on('uncaughtException', (error) => {
    log.fatal({ err: error }, 'unexpected error');
    noteFailedStart(dataPath, error);
    process.exitCode = 1;
    stop('uncaughtException');
  });

  try {
    await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    // Integrations may already be connected, which would keep the process alive.
    await app.close();
    throw error;
  }
  log.info({ version: VERSION, dataPath }, 'Nexum+ is ready');
  update.confirmStart(() => history.release());
} catch (error) {
  log.fatal({ err: error }, 'could not start');
  noteFailedStart(config.dataPath, error);
  process.exitCode = 1;
}

function readConfig(): Config {
  try {
    return loadConfig(process.env);
  } catch (error) {
    // The logger is not configured yet, and a stack trace would not help whoever set the variable.
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
