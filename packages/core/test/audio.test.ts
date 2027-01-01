import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough, Readable } from 'node:stream';
import { buffer as read } from 'node:stream/consumers';
import { AudioError, type AudioFormat, type AudioOutput, type AudioOutputHandle, type DeviceHandle, type EntryAudio, type EntryContext, type OutputSound } from '@nexumplus/sdk';
import { FakeAudio } from '@nexumplus/sdk/testing';
import { pino } from 'pino';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { addressFor } from '../src/audio/address.ts';
import { FakeAudioSystem } from '../src/audio/fake-system.ts';
import { parseOutputs } from '../src/audio/server-outputs.ts';
import { SharedSamples } from '../src/audio/shared-samples.ts';
import { wavHeader } from '../src/audio/wav.ts';
import { migrate, openSqliteStorage } from '../src/storage/sqlite.ts';
import { MIGRATIONS } from '../src/storage/migrations.ts';
import { DESCRIPTOR, FIXTURES, useFake } from './fake-integration.ts';
import { API_PERMISSIONS, browser, connect, onboard, signInAs, startTestServer, withToken, type Message } from './helpers.ts';

const FORMAT: AudioFormat = { encoding: 's16le', sampleRate: 16_000, channels: 1 };
const SAMPLES = Buffer.from(Int16Array.from({ length: 4_000 }, (_, at) => at).buffer);
const HDMI = 'server:plughw:CARD=vc4hdmi,DEV=0';
const CLIENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const waitFor = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 5_000, interval: 5 });
const samplesOf = (bytes = SAMPLES) => Readable.from([bytes], { objectMode: false });

/** A listening server with one entry, whose device makes sound, and the administrator. */
async function start({ system = new FakeAudioSystem() }: { system?: FakeAudioSystem } = {}) {
  let audio!: EntryAudio;
  let device!: DeviceHandle;
  let silent!: DeviceHandle;
  let other!: DeviceHandle;
  useFake({
    setup: (entry: EntryContext<unknown>) => {
      audio = entry.audio!;
      device = entry.addDevice({ ...DESCRIPTOR, playsAudio: true }, { send: async () => 'confirmed' });
      silent = entry.addDevice({ ...DESCRIPTOR, key: 'two', name: 'Silent box' }, { send: async () => 'confirmed' });
      other = entry.addDevice({ ...DESCRIPTOR, key: 'three', name: 'Other box', playsAudio: true }, { send: async () => 'confirmed' });
    },
  });
  const log = pino({ level: 'silent' });
  const server = await startTestServer({ log, integrationsPath: FIXTURES, audio: { system } });
  await server.audio.refresh();
  const { cookie, id: userId } = await onboard(server);
  const send = browser(server, cookie);
  await send('PATCH', '/integrations/fake', { enabled: true });
  const { body } = await send('POST', '/flows', { integration: 'fake' });
  await server.app.listen({ host: '127.0.0.1', port: 0 });
  const { port } = server.app.server.address() as AddressInfo;
  return {
    server,
    log,
    system,
    send,
    cookie,
    userId,
    entry: (body.entry as { id: string }).id,
    get audio() {
      return audio;
    },
    get device() {
      return device;
    },
    get silent() {
      return silent;
    },
    play: (samples: Readable = samplesOf(), from = device) => audio.play(from, { format: FORMAT, samples }),
    choose: async (targets: string[] | null, id = 'fake_box') => expect((await send('PUT', `/devices/${id}/audio`, { targets })).status).toBe(200),
    get other() {
      return other;
    },
    outputs: async () => (await send('GET', '/audio')).body as { outputs: { id: string; name: string; kind: string; available: boolean }[]; default: { targets: string[]; chosen: boolean } },
    state: () => server.state.read('device/fake_box')!,
    read: (path: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}${path}`, { headers }),
  };
}

type Started = Awaited<ReturnType<typeof start>>;

/** A tab of a browser with sound on. */
async function openTab({ server, cookie }: Pick<Started, 'server' | 'cookie'>, { client = CLIENT, name = 'Phone', ready = true } = {}) {
  const connection = await connect(server, { cookie });
  connection.send({ id: 1, type: 'audio_on', client, name, ready });
  const answer = await connection.next();
  return { ...connection, answer, nextOf: async (type: string): Promise<Message> => {
    for (;;) {
      const message = await connection.next();
      if (message.type === type) return message;
    }
  } };
}

/** Plays as a browser does: reads the stream to its end, then says so. */
async function listen({ read }: Started, tab: Awaited<ReturnType<typeof openTab>>, cookie: string): Promise<Buffer> {
  const { stream, url } = (await tab.nextOf('audio_play')) as unknown as { stream: string; url: string };
  const response = await read(url, { cookie });
  expect(response.headers.get('content-type')).toBe('audio/wav');
  tab.send({ type: 'audio_report', stream, state: 'started' });
  const heard = Buffer.from(await response.arrayBuffer());
  tab.send({ type: 'audio_report', stream, state: 'ended' });
  return heard;
}

/** An output of an integration that keeps what it hears. */
function recorder(key = 'speaker') {
  const heard: Buffer[] = [];
  const sounds: OutputSound[] = [];
  const stop = vi.fn();
  const output: AudioOutput = {
    key,
    name: 'Kitchen',
    play: (sound) => {
      sounds.push(sound);
      const ended = (async () => {
        for await (const chunk of sound.openSamples()) heard.push(chunk as Buffer);
      })();
      return { ended, stop };
    },
  };
  return { output, sounds, stop, heard: () => Buffer.concat(heard) };
}

describe('The outputs of the server', () => {
  it('are those that suit any sound, the default one first', () => {
    expect(parseOutputs('null\n    Nothing\nhw:CARD=b1\n    Raw\nplughw:CARD=b1,DEV=0\n    bcm2835\nplughw:CARD=x;rm\n    Bad\nplughw:CARD=y\nnext\n')).toEqual([
      { device: 'default', name: 'Default output' },
      { device: 'plughw:CARD=b1,DEV=0', name: 'bcm2835' },
      { device: 'plughw:CARD=y', name: 'plughw:CARD=y' },
    ]);
    expect(parseOutputs('null\n    Nothing\n')).toEqual([]);
    expect(parseOutputs('default\n    PipeWire\n')).toHaveLength(1);
  });

  it('are looked at again when they are asked for', async () => {
    const { system, outputs } = await start();
    expect(await outputs()).toEqual({
      outputs: [
        { id: 'server:default', kind: 'server', name: 'Default output', available: true, integration: null },
        { id: HDMI, kind: 'server', name: 'vc4-hdmi, MAI PCM', available: true, integration: null },
      ],
      default: { targets: ['server:default'], chosen: false },
    });
    system.outputs = {};
    expect(await outputs()).toEqual({ outputs: [], default: { targets: ['clients'], chosen: false } });
    system.hasPlayer = false;
    expect((await outputs()).outputs).toEqual([]);
  });

  it('stay in the list, unavailable, when they were chosen', async () => {
    const { system, send, choose, outputs } = await start();
    await choose([HDMI]);
    system.outputs = { 'plughw:CARD=usb': 'USB' };
    expect((await outputs()).outputs.at(-1)).toMatchObject({ id: HDMI, available: false });
    // A choice can be given back as it is.
    expect((await send('PUT', '/devices/fake_box/audio', { targets: [HDMI] })).status).toBe(200);
  });
});

describe('A browser with sound on', () => {
  it('is an output with a name, that the server remembers while it is away', async () => {
    const started = await start();
    const { server, send, userId, outputs } = started;
    const tab = await openTab(started);
    expect(tab.answer).toEqual({ id: 1, type: 'result', ok: true, audio: { client: CLIENT, name: 'Phone' } });
    const output = { id: `client:${CLIENT}`, kind: 'client', name: 'Phone', integration: null };
    expect((await outputs()).outputs).toContainEqual({ ...output, available: true });
    expect(server.state.read('audio')).toMatchObject({ [`client:${CLIENT}.name`]: 'Phone', [`client:${CLIENT}.available`]: true, 'default.server:default': true });

    tab.socket.close();
    await waitFor(() => expect(server.state.read('audio')).toMatchObject({ [`client:${CLIENT}.available`]: false }));
    expect((await send('GET', '/audio/clients')).body).toEqual([
      { id: CLIENT, output: output.id, name: 'Phone', account: { id: userId, name: 'boss' }, connected: false, lastSeenAt: expect.any(String) },
    ]);
    // The name it gives only counts the first time.
    expect((await openTab(started, { name: 'Other' })).answer).toMatchObject({ audio: { name: 'Phone' } });
  });

  it('is one client however many tabs it has, and one of them plays', async () => {
    const started = await start();
    const { outputs, choose, play } = started;
    const first = await openTab(started);
    const second = await openTab(started, { ready: false });
    await choose([`client:${CLIENT}`]);
    expect((await outputs()).outputs.filter(({ kind }) => kind === 'client')).toHaveLength(1);

    // The one the browser lets play.
    let sound = play();
    const { stream } = await first.nextOf('audio_play');
    first.send({ type: 'audio_report', stream, state: 'ended' });
    await sound.ended;
    // Both can: the latest.
    second.send({ id: 2, type: 'audio_on', client: CLIENT, name: 'Phone', ready: true });
    expect(await second.next()).toMatchObject({ id: 2, ok: true });
    sound = play();
    second.send({ type: 'audio_report', stream: (await second.nextOf('audio_play')).stream, state: 'ended' });
    await sound.ended;
    expect(first.messages.filter(({ type }) => type === 'audio_play')).toEqual([]);

    first.socket.close();
    await first.closed;
    expect((await outputs()).outputs.find(({ kind }) => kind === 'client')).toMatchObject({ available: true });
    second.send({ id: 3, type: 'audio_off' });
    expect(await second.nextOf('result')).toMatchObject({ ok: true });
    await waitFor(async () => expect((await outputs()).outputs.find(({ kind }) => kind === 'client')).toMatchObject({ available: false }));
  });

  it('is renamed by its account or whoever manages the server, and belongs to nobody else', async () => {
    const started = await start();
    const { server } = started;
    const viewer = await signInAs(server, 'viewer');
    const controller = await signInAs(server, 'controller');
    const tab = await openTab({ server, cookie: viewer.cookie });
    const rename = (cookie: string, name: string) => browser(server, cookie)('PATCH', `/audio/clients/${CLIENT}`, { name });
    expect(await rename(viewer.cookie, 'Tablet')).toMatchObject({ status: 200, body: { name: 'Tablet' } });
    expect(await tab.nextOf('audio_client')).toEqual({ type: 'audio_client', client: CLIENT, name: 'Tablet' });
    expect(await rename(controller.cookie, 'Mine')).toMatchObject({ status: 403, body: { error: { code: 'forbidden' } } });
    expect((await rename(started.cookie, 'Hall')).status).toBe(200);

    const thief = await openTab({ server, cookie: controller.cookie });
    expect(thief.answer).toMatchObject({ ok: false, error: { code: 'audio_client_taken' } });
    for (const wrong of [{ client: 'x' }, { client: CLIENT, name: ' ', ready: true }, { client: CLIENT, name: 'a' }]) {
      thief.send({ type: 'audio_on', ...wrong });
      expect(await thief.next()).toMatchObject({ ok: false, error: { code: 'invalid_message' } });
    }
  });

  it('is forgotten with every choice it was in, and its sound turned off', async () => {
    const started = await start();
    const { server, send, choose, outputs } = started;
    const tab = await openTab(started);
    await choose([`client:${CLIENT}`]);
    await send('PUT', '/audio/default', { targets: [`client:${CLIENT}`, HDMI] });
    const viewer = await signInAs(server, 'viewer');
    const forget = `/audio/clients/${CLIENT}`;
    expect((await browser(server, viewer.cookie)('DELETE', forget)).status).toBe(403);
    expect((await browser(server, viewer.cookie)('GET', '/audio/clients')).status).toBe(403);

    expect((await send('DELETE', forget)).status).toBe(204);
    expect(await tab.nextOf('audio_off')).toEqual({ type: 'audio_off' });
    expect(await outputs()).toMatchObject({ default: { targets: [HDMI], chosen: true } });
    expect((await outputs()).outputs.some(({ kind }) => kind === 'client')).toBe(false);
    expect((await send('GET', '/devices/fake_box')).body.audio).toEqual({ targets: null });
    expect((await send('DELETE', forget)).body.error.code).toBe('unknown_audio_client');
  });

  it('goes away with its account', async () => {
    const started = await start();
    const { server, send, outputs } = started;
    const { cookie, id } = await signInAs(server, 'viewer');
    const tab = await openTab({ server, cookie });
    await send('PUT', '/audio/default', { targets: [`client:${CLIENT}`] });
    await send('DELETE', `/users/${id}`);
    expect(await tab.closed).toBe(4401);
    expect(await outputs()).toMatchObject({ outputs: [{ kind: 'server' }, { kind: 'server' }], default: { targets: ['server:default'], chosen: false } });
  });
});

describe('Where a device is heard', () => {
  it('is chosen by whoever configures it, and by default by whoever manages the server', async () => {
    const { server, send, outputs } = await start();
    const { body: role } = await send('POST', '/roles', { name: 'Installer', permissions: ['devices.view', 'devices.configure'] });
    const user = await send('POST', '/users', { username: 'installer', role: role.id, password: 'correct horse battery', restrictions: { devices: ['fake_box'] } });
    expect(user.status).toBe(201);
    const { secret } = server.accounts.openSession(server.accounts.getUser(user.body.id as string));
    const installer = browser(server, `nexum_session=${secret}`);
    expect(await installer('PUT', '/devices/fake_box/audio', { targets: [HDMI] })).toMatchObject({ status: 200, body: { audio: { targets: [HDMI] } } });
    expect((await installer('PUT', '/audio/default', { targets: [HDMI] })).status).toBe(403);
    expect(await installer('PUT', '/devices/silent_box/audio', { targets: [HDMI] })).toMatchObject({ status: 403, body: { error: { code: 'device_not_allowed' } } });
    const viewer = await signInAs(server, 'viewer');
    expect((await browser(server, viewer.cookie)('PUT', '/devices/fake_box/audio', { targets: null })).status).toBe(403);

    expect(await send('PUT', '/devices/silent_box/audio', { targets: [HDMI] })).toMatchObject({ status: 400, body: { error: { code: 'no_sound' } } });
    expect((await send('GET', '/devices/silent_box')).body.audio).toBeNull();
    expect(await send('PUT', '/audio/default', { targets: ['server:nowhere'] })).toMatchObject({ status: 400, body: { error: { code: 'unknown_output' } } });
    expect((await send('PUT', '/audio/default', { targets: [] })).status).toBe(400);
    expect((await send('PUT', '/audio/default', { targets: ['clients', HDMI] })).body.default).toEqual({ targets: ['clients', HDMI], chosen: true });
    await send('PUT', '/audio/default', { targets: null });
    expect((await outputs()).default).toEqual({ targets: ['server:default'], chosen: false });
  });

  it('survives a restart of its integration', async () => {
    const { send, choose, entry } = await start();
    await choose(['clients']);
    await send('POST', `/entries/${entry}/reload`);
    expect((await send('GET', '/devices/fake_box')).body.audio).toEqual({ targets: ['clients'] });
  });

  it('comes from the output a voice named before', () => {
    const folder = mkdtempSync(join(tmpdir(), 'nexum-audio-'));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
    const path = join(folder, 'nexum.db');
    const db = new DatabaseSync(path);
    migrate(db, MIGRATIONS.filter(({ version }) => version < 12));
    for (const [id, integration, output] of [['a', 'voices', 'plughw:CARD=vc4hdmi,DEV=0'], ['b', 'voices', 'default'], ['c', 'other', 'hw']] as const) {
      db.prepare('INSERT INTO entries (id, integration_id, title, data, discovered, created_at) VALUES (?, ?, ?, ?, ?, 0)').run(id, integration, id, JSON.stringify({ name: id, output }), '[]');
      db.prepare('INSERT INTO device_ids (id, integration_id, device_key) VALUES (?, ?, ?)').run(`device_${id}`, integration, id);
      db.prepare('INSERT INTO devices (id, entry_id, integration_id, device_key, name, descriptor, created_at) VALUES (?, ?, ?, ?, ?, ?, 0)').run(`device_${id}`, id, integration, id, id, '{}');
    }
    db.close();
    const storage = openSqliteStorage(path);
    expect(storage.devices.listAudioTargets()).toEqual([{ deviceId: 'device_a', targets: [HDMI] }]);
    expect(storage.entries.list().map(({ data }) => data)).toEqual([{ name: 'a' }, { name: 'b' }, { name: 'c', output: 'hw' }]);
    storage.close();
  });
});

describe('A sound', () => {
  it('is played by the server', async () => {
    const { system, choose, play, state } = await start();
    const sound = play();
    await sound.ended;
    await choose([HDMI]);
    await play().ended;
    expect(system.played.map(({ args }) => args[2])).toEqual(['default', 'plughw:CARD=vc4hdmi,DEV=0']);
    expect(system.played[0]!.args).toEqual(['-q', '-D', 'default', '-t', 'raw', '-f', 'S16_LE', '-c', '1', '-r', '16000', '-']);
    for (const { received } of system.played) expect(received).toEqual(SAMPLES);
    expect(Object.keys(state()).filter((key) => key.startsWith('sound.'))).toEqual([]);
  });

  it('is read by one browser as it is made, and by nobody else', async () => {
    const started = await start();
    const { server, cookie, choose, play, read, state } = started;
    const tab = await openTab(started);
    const bystander = await openTab(started, { client: OTHER });
    await choose([`client:${CLIENT}`]);
    const source = new PassThrough();
    const sound = play(source);
    const { stream, url } = (await tab.nextOf('audio_play')) as unknown as { stream: string; url: string };
    expect(url).toBe(`/api/v1/audio/streams/${stream}`);

    source.write(SAMPLES.subarray(0, 1_001));
    const response = await read(url, { cookie });
    const reader = response.body!.getReader();
    let heard = Buffer.alloc(0);
    // It is not over, and yet what was said is there: whole samples only.
    while (heard.length < 44 + 1_000) heard = Buffer.concat([heard, (await reader.read()).value!]);
    expect(heard).toEqual(Buffer.concat([wavHeader(FORMAT), SAMPLES.subarray(0, 1_000)]));
    expect(state()).toMatchObject({ [`sound.client:${CLIENT}`]: 'starting' });
    tab.send({ type: 'audio_report', stream, state: 'started' });
    await waitFor(() => expect(state()).toMatchObject({ [`sound.client:${CLIENT}`]: 'playing' }));

    const viewer = await signInAs(server, 'viewer');
    expect((await read(url)).status).toBe(401);
    expect((await read(url, { cookie: viewer.cookie })).status).toBe(404);
    // Another session of the same person.
    const { secret } = server.accounts.openSession(server.accounts.getUser(started.userId));
    expect((await read(url, { cookie: `nexum_session=${secret}` })).status).toBe(404);

    source.end(SAMPLES.subarray(1_001));
    for (let part = await reader.read(); !part.done; part = await reader.read()) heard = Buffer.concat([heard, part.value]);
    expect(heard.subarray(44)).toEqual(SAMPLES);
    // Complete: the length is known by now.
    expect((await read(url, { cookie })).headers.get('content-length')).toBe(String(SAMPLES.length + 44));
    tab.send({ type: 'audio_report', stream, state: 'ended' });
    await sound.ended;
    expect((await read(url, { cookie })).status).toBe(404);
    expect(bystander.messages).toEqual([]);
  });

  it('is read with the access token of an app', async () => {
    const { server, choose, play, read, userId } = await start();
    await choose(['clients']);
    const { auth } = server.accounts.openSession(server.accounts.getUser(userId));
    const { secret } = server.accounts.createAccessToken(auth, { kind: 'api', name: 'App', permissions: API_PERMISSIONS });
    const app = await connect(server);
    app.send({ type: 'auth', token: secret });
    await app.next();
    app.send({ id: 1, type: 'audio_on', client: CLIENT, name: 'App', ready: true });
    await app.next();
    const sound = play();
    const { stream, url } = (await app.next()) as unknown as { stream: string; url: string };
    const response = await read(url, { authorization: `Bearer ${secret}` });
    expect(Buffer.from(await response.arrayBuffer()).subarray(44)).toEqual(SAMPLES);
    app.send({ type: 'audio_report', stream, state: 'ended' });
    await sound.ended;
    expect((await withToken(server, secret)('GET', '/audio')).status).toBe(200);
  });

  it('reaches every browser, the server and an integration at once', async () => {
    const started = await start();
    const { system, cookie, choose, play, audio } = started;
    const speaker = recorder();
    const { id } = audio.addOutput(speaker.output);
    const tabs = [await openTab(started), await openTab(started, { client: OTHER })];
    await choose(['clients', 'server:default', id]);
    const sound = play();
    const heard = await Promise.all(tabs.map((tab) => listen(started, tab, cookie)));
    await sound.ended;
    for (const bytes of [...heard.map((wav) => wav.subarray(44)), system.played[0]!.received, speaker.heard()]) expect(bytes).toEqual(SAMPLES);

    // Only those that were chosen.
    await choose([`client:${OTHER}`]);
    const second = play();
    await listen(started, tabs[1]!, cookie);
    await second.ended;
    expect(tabs[0]!.messages.filter(({ type }) => type === 'audio_play')).toEqual([]);
  });

  it('goes on when one output fails, which the device tells until the next sound', async () => {
    const started = await start();
    const { system, choose, play, state, cookie } = started;
    system.broken.set('plughw:CARD=vc4hdmi,DEV=0', 'Device or resource busy');
    const tab = await openTab(started);
    await choose([HDMI, `client:${CLIENT}`, 'server:default']);
    let sound = play();
    const { stream } = await tab.nextOf('audio_play');
    tab.send({ type: 'audio_report', stream, state: 'failed', reason: 'blocked' });
    await sound.ended;
    expect(state()).toMatchObject({ [`sound.${HDMI}`]: 'failed', [`sound.client:${CLIENT}`]: 'blocked' });
    expect(state()).not.toHaveProperty('sound.server:default');

    system.broken.clear();
    sound = play();
    await listen(started, tab, cookie);
    await sound.ended;
    expect(Object.keys(state()).filter((key) => key.startsWith('sound.'))).toEqual([]);
  });

  it('tells its source when every output failed', async () => {
    const { system, choose, play, state, audio } = await start();
    system.broken.set('default', 'busy');
    const error = await play().ended.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AudioError);
    expect(error).toMatchObject({ code: 'failed', message: expect.stringContaining('busy') });

    // No browser is there.
    await choose(['clients']);
    await expect(play().ended).rejects.toMatchObject({ code: 'no_output' });
    expect(state()).toMatchObject({ 'sound.clients': 'unavailable' });

    const { id } = audio.addOutput({ key: 'bad', name: 'Bad', play: () => Promise.reject(new Error('no route')) });
    await choose([id]);
    const samples = new PassThrough();
    await expect(play(samples).ended).rejects.toMatchObject({ code: 'failed' });
    expect(samples.destroyed).toBe(true);
  });

  it('ends with the error of its source, on every output', async () => {
    const { system, play, state } = await start();
    const source = new PassThrough();
    const sound = play(source);
    await waitFor(() => expect(system.played).toHaveLength(1));
    source.destroy(new Error('engine broke'));
    await expect(sound.ended).rejects.toThrow('engine broke');
    await waitFor(() => expect(system.played[0]!.isRunning).toBe(false));
    expect(Object.keys(state()).filter((key) => key.startsWith('sound.'))).toEqual([]);
  });

  it('is stopped everywhere by its source', async () => {
    const started = await start();
    const { system, choose, play, audio, read, cookie } = started;
    const stop = vi.fn();
    const { id } = audio.addOutput({ key: 'speaker', name: 'Kitchen', play: () => ({ ended: new Promise(() => {}), stop }) });
    const tab = await openTab(started);
    await choose(['clients', 'server:default', id]);
    const source = new PassThrough();
    const sound = play(source);
    const { stream, url } = (await tab.nextOf('audio_play')) as unknown as { stream: string; url: string };
    await waitFor(() => expect(system.played).toHaveLength(1));
    await sound.stop();
    expect(system.played[0]!.isRunning).toBe(false);
    expect(stop).toHaveBeenCalledOnce();
    expect(await tab.nextOf('audio_stop')).toEqual({ type: 'audio_stop', stream });
    await sound.ended;
    expect(source.destroyed).toBe(true);
    expect((await read(url, { cookie })).status).toBe(404);
  });

  it('is ended by the general stop, whatever the integration does, and none starts before it is released', async () => {
    const started = await start();
    const { system, choose, play, send } = started;
    system.isEndless = true;
    const tab = await openTab(started);
    await choose(['clients', 'server:default']);
    const sound = play();
    await tab.nextOf('audio_play');
    await waitFor(() => expect(system.played).toHaveLength(1));
    await send('POST', '/safety/stop');
    await tab.nextOf('audio_stop');
    await sound.ended;
    expect(system.played[0]!.isRunning).toBe(false);
    const samples = samplesOf();
    expect(() => play(samples)).toThrow('Everything is stopped');
    expect(samples.destroyed).toBe(true);
    await send('POST', '/safety/release');
    system.isEndless = false;
    await choose(null);
    await play().ended;
  });

  it('fails on a browser that goes away', async () => {
    const started = await start();
    const { choose, play, state } = started;
    const tab = await openTab(started);
    await choose([`client:${CLIENT}`]);
    const sound = play(new PassThrough());
    await tab.nextOf('audio_play');
    tab.socket.close();
    await expect(sound.ended).rejects.toMatchObject({ code: 'no_output' });
    expect(state()).toMatchObject({ [`sound.client:${CLIENT}`]: 'unavailable' });
  });

  it('is only accepted from a device of the entry that says it makes some', async () => {
    const { audio, silent, device } = await start();
    const play = (from: DeviceHandle, format = FORMAT) => () => audio.play(from, { format, samples: samplesOf() });
    expect(play(silent)).toThrow('does not say that it plays audio');
    expect(play({ ...device, id: 'elsewhere' })).toThrow('not a device of this entry');
    for (const wrong of [{ channels: 0 }, { sampleRate: 1 }, { encoding: 'mp3' as 's16le' }]) {
      expect(play(device, { ...FORMAT, ...wrong })).toThrow('not supported');
    }
  });
});

describe('One sound at a time on an output', () => {
  const OTHER_BOX = 'other_box';
  const deviceOf = ({ args }: { args: readonly string[] }) => args[2];
  const soundStates = (state: Record<string, unknown>) => Object.fromEntries(Object.entries(state).filter(([key]) => key.startsWith('sound.')));

  /** Two devices that make sound, and what the server warns of. */
  async function startBoth() {
    const started = await start();
    started.system.isEndless = true;
    const warn = vi.spyOn(started.log, 'warn');
    return {
      ...started,
      warn,
      playOther: (samples: Readable = samplesOf()) => started.play(samples, started.other),
      stateOf: (id: string) => soundStates(started.server.state.read(`device/${id}`)!),
      running: () => started.system.played.filter(({ isRunning }) => isRunning).map(deviceOf),
    };
  }

  /** Whether it has settled yet. */
  function follow(ended: Promise<void>) {
    const settled = vi.fn();
    void ended.then(settled);
    return settled;
  }

  it('leaves the other outputs alone: two devices are heard together', async () => {
    const { choose, play, playOther, running, stateOf } = await startBoth();
    await choose([HDMI], OTHER_BOX);
    const [first, second] = [play(), playOther()];
    await waitFor(() => expect(running()).toEqual(['default', 'plughw:CARD=vc4hdmi,DEV=0']));
    await waitFor(() => expect(stateOf(OTHER_BOX)).toEqual({ [`sound.${HDMI}`]: 'playing' }));
    expect(stateOf('fake_box')).toEqual({ 'sound.server:default': 'playing' });
    await Promise.all([first.stop(), second.stop()]);
  });

  it('is the latest, whatever device the former came from, which ends as if it had been stopped', async () => {
    const { system, play, playOther, running, stateOf, warn } = await startBoth();
    const source = new PassThrough();
    const first = play(source);
    await waitFor(() => expect(running()).toEqual(['default']));
    const second = playOther();
    await first.ended;
    expect(source.destroyed).toBe(true);
    expect(system.played[0]!.isRunning).toBe(false);
    await waitFor(() => expect(running()).toEqual(['default']));
    expect(system.played).toHaveLength(2);
    expect(stateOf('fake_box')).toEqual({});
    // Also from the same device.
    const third = playOther();
    await second.ended;
    await waitFor(() => expect(system.played).toHaveLength(3));
    await waitFor(() => expect(stateOf(OTHER_BOX)).toEqual({ 'sound.server:default': 'playing' }));
    await third.stop();
    expect(running()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('is the latest of those asked for at once, and the others are never heard after it', async () => {
    const { system, play, playOther, running } = await startBoth();
    const former = [play(), playOther(), play()];
    const last = playOther(samplesOf(Buffer.alloc(8, 1)));
    await Promise.all(former.map(({ ended }) => ended));
    await waitFor(() => expect(running()).toEqual(['default']));
    await waitFor(() => expect(system.played.at(-1)!.received).toEqual(Buffer.alloc(8, 1)));
    await last.stop();
  });

  it('replaces the former there only: it goes on elsewhere, and ends once it has nowhere left', async () => {
    const { choose, play, playOther, running, stateOf, warn } = await startBoth();
    await choose(['server:default', HDMI]);
    const first = play();
    await waitFor(() => expect(running()).toHaveLength(2));
    const isOver = follow(first.ended);
    const second = playOther();
    await waitFor(() => expect(running()).toEqual(['plughw:CARD=vc4hdmi,DEV=0', 'default']));
    expect(stateOf('fake_box')).toEqual({ [`sound.${HDMI}`]: 'playing' });
    expect(isOver).not.toHaveBeenCalled();
    await choose([HDMI], OTHER_BOX);
    const third = playOther();
    await first.ended;
    await waitFor(() => expect(running()).toEqual(['default', 'plughw:CARD=vc4hdmi,DEV=0']));
    await Promise.all([second.stop(), third.stop()]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('is no failure for a sound that failed on its other outputs', async () => {
    const { system, choose, play, playOther, running, stateOf, warn } = await startBoth();
    system.broken.set('plughw:CARD=vc4hdmi,DEV=0', 'busy');
    await choose(['server:default', HDMI]);
    const first = play();
    await waitFor(() => expect(stateOf('fake_box')).toEqual({ [`sound.${HDMI}`]: 'failed', 'sound.server:default': 'playing' }));
    const second = playOther();
    await first.ended;
    expect(stateOf('fake_box')).toEqual({ [`sound.${HDMI}`]: 'failed' });
    await waitFor(() => expect(running()).toEqual(['default']));
    await second.stop();
    // Only what really failed is in the log.
    expect(warn).toHaveBeenCalledOnce();
  });

  it('holds for a browser, told to stop the former before it plays the next', async () => {
    const started = await startBoth();
    const { choose, play, playOther, warn, read, cookie } = started;
    const tab = await openTab(started);
    const bystander = await openTab(started, { client: OTHER });
    await choose(['clients']);
    await choose([`client:${CLIENT}`], OTHER_BOX);
    const first = play(new PassThrough());
    const former = (await tab.nextOf('audio_play')) as unknown as { stream: string; url: string };
    const elsewhere = await bystander.nextOf('audio_play');
    const isOver = follow(first.ended);
    const second = playOther();
    expect(await tab.next()).toEqual({ type: 'audio_stop', stream: former.stream });
    const next = await tab.next();
    expect(next).toMatchObject({ type: 'audio_play' });
    expect((await read(former.url, { cookie })).status).toBe(404);
    // What it says of the former comes too late.
    tab.send({ type: 'audio_report', stream: former.stream, state: 'failed', reason: 'failed' });
    tab.send({ type: 'audio_report', stream: next.stream, state: 'ended' });
    await second.ended;
    expect(isOver).not.toHaveBeenCalled();
    expect(bystander.messages).toEqual([]);
    bystander.send({ type: 'audio_report', stream: elsewhere.stream, state: 'ended' });
    await first.ended;
    expect(warn).not.toHaveBeenCalled();
  });

  it('holds for an output of an integration, stopped before it is asked to play the next', async () => {
    const { audio, choose, play, playOther, warn } = await startBoth();
    const calls: string[] = [];
    const { id } = audio.addOutput({
      key: 'speaker',
      name: 'Kitchen',
      play: () => {
        const number = calls.filter((call) => call.startsWith('play')).length + 1;
        calls.push(`play ${number}`);
        const { promise: ended, reject } = Promise.withResolvers<void>();
        // Some complain about being cut.
        return { ended, stop: async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          calls.push(`stop ${number}`);
          reject(new Error('aborted'));
        } };
      },
    });
    await choose([id]);
    await choose([id], OTHER_BOX);
    const first = play();
    await waitFor(() => expect(calls).toEqual(['play 1']));
    const second = playOther();
    await first.ended;
    await waitFor(() => expect(calls).toEqual(['play 1', 'stop 1', 'play 2']));
    await second.stop();
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not wait for ever for an output that does not stop', async () => {
    const { audio, choose, play } = await startBoth();
    const asked = vi.fn();
    const { id } = audio.addOutput({ key: 'speaker', name: 'Kitchen', play: () => {
      asked();
      return { ended: new Promise(() => {}), stop: () => new Promise(() => {}) };
    } });
    await choose([id]);
    const first = play();
    await waitFor(() => expect(asked).toHaveBeenCalledOnce());
    play();
    await first.ended;
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
  });

  it('is none after the general stop, even for one that was waiting for its turn', async () => {
    const { audio, choose, play, playOther, send } = await startBoth();
    const asked = vi.fn();
    const { id } = audio.addOutput({ key: 'speaker', name: 'Kitchen', play: () => {
      asked();
      return { ended: new Promise(() => {}), stop: () => new Promise((resolve) => setTimeout(resolve, 100)) };
    } });
    await choose([id]);
    await choose([id], OTHER_BOX);
    const first = play();
    await waitFor(() => expect(asked).toHaveBeenCalledOnce());
    const second = playOther();
    await send('POST', '/safety/stop');
    await Promise.all([first.ended, second.ended]);
    expect(asked).toHaveBeenCalledOnce();
  });
});

describe('The test sound', () => {
  it('is a short tone on the outputs given, or on the default ones', async () => {
    const { system, send } = await start();
    expect(await send('POST', '/audio/test', { targets: [HDMI] })).toEqual(expect.objectContaining({ status: 200, body: { failures: [] } }));
    await send('POST', '/audio/test', { targets: null });
    expect(system.played.map(({ args }) => args[2])).toEqual(['plughw:CARD=vc4hdmi,DEV=0', 'default']);
    const [{ args, received }] = system.played as [(typeof system.played)[number]];
    const rate = Number(args[args.indexOf('-r') + 1]);
    expect(received.length / 2 / rate).toBeGreaterThan(0.2);
    expect(received.length / 2 / rate).toBeLessThanOrEqual(1);
    expect(received.some((byte) => byte !== 0)).toBe(true);
  });

  it('takes the place of what plays there', async () => {
    const { system, play, send } = await start();
    const sound = play(new PassThrough());
    await waitFor(() => expect(system.played).toHaveLength(1));
    expect((await send('POST', '/audio/test', { targets: ['server:default'] })).body).toEqual({ failures: [] });
    await sound.ended;
    expect(system.played[0]!.isRunning).toBe(false);
  });

  it('tells where it was not heard', async () => {
    const { system, send } = await start();
    system.broken.set('default', 'busy');
    expect((await send('POST', '/audio/test', { targets: ['server:default', HDMI] })).body).toEqual({ failures: [{ output: 'server:default', reason: 'failed' }] });
    expect((await send('POST', '/audio/test', { targets: ['clients'] })).body).toEqual({ failures: [{ output: 'clients', reason: 'unavailable' }] });
    expect(await send('POST', '/audio/test', { targets: ['server:nowhere'] })).toMatchObject({ status: 400, body: { error: { code: 'unknown_output' } } });
  });

  it('is for whoever manages the server, and obeys the general stop', async () => {
    const { server, system, send } = await start();
    const controller = await signInAs(server, 'controller');
    expect((await browser(server, controller.cookie)('POST', '/audio/test', { targets: null })).status).toBe(403);
    system.isEndless = true;
    const testing = send('POST', '/audio/test', { targets: null });
    await waitFor(() => expect(system.played).toHaveLength(1));
    await send('POST', '/safety/stop');
    expect(await testing).toMatchObject({ status: 200, body: { failures: [] } });
    expect(await send('POST', '/audio/test', { targets: null })).toMatchObject({ status: 409, body: { error: { code: 'general_stop_active' } } });
    expect(system.played).toHaveLength(1);
  });
});

describe('An output of an integration', () => {
  const add = ({ audio }: Started, output: AudioOutput): AudioOutputHandle => audio.addOutput(output);

  it('gives a speaker an address that needs no account and ends with the sound', async () => {
    const started = await start();
    const { choose, play, read } = started;
    const urls: string[] = [];
    let end!: () => void;
    const { id } = add(started, {
      key: 'speaker',
      name: 'Kitchen',
      play: ({ getUrl }) => {
        urls.push(getUrl('127.0.0.1'), getUrl());
        return { ended: new Promise<void>((resolve) => (end = resolve)), stop: () => {} };
      },
    });
    await choose([id]);
    const sound = play();
    await waitFor(() => expect(urls).toHaveLength(2));
    const [url] = urls;
    expect(url).toBe(urls[1]);
    const path = new URL(url!).pathname;
    // 256 bits, in base64.
    expect(path).toMatch(/^\/api\/v1\/audio\/shared\/nxa_[\w-]{43}\.wav$/);
    const head = await fetch(url!, { method: 'HEAD' });
    expect([head.status, head.headers.get('content-type')]).toEqual([200, 'audio/wav']);
    // Twice: some look at the beginning first.
    for (let time = 0; time < 2; time += 1) expect(Buffer.from(await (await fetch(url!)).arrayBuffer()).subarray(44)).toEqual(SAMPLES);
    expect((await read(`${path.slice(0, -8)}AAAA.wav`)).status).toBe(404);
    // No other right comes with it.
    const key = path.split('/').at(-1)!.replace('.wav', '');
    expect((await read('/api/v1/devices', { authorization: `Bearer ${key}` })).status).toBe(401);
    end();
    await sound.ended;
    expect((await fetch(url!)).status).toBe(404);
  });

  it('is there as long as its entry, and says whether it can be reached', async () => {
    const started = await start();
    const { server, send, choose, play, outputs, entry, state } = started;
    const speaker = recorder();
    const handle = add(started, speaker.output);
    expect(handle.id).toBe(`integration:${entry}:speaker`);
    expect(() => add(started, speaker.output)).toThrow('twice');
    expect(() => add(started, { ...speaker.output, key: 'a.b' })).toThrow('not a valid key');
    const find = async () => (await outputs()).outputs.find(({ id }) => id === handle.id);
    expect(await find()).toEqual({ id: handle.id, kind: 'integration', name: 'Kitchen', available: true, integration: 'fake' });
    handle.rename('Hall');
    handle.setAvailable(false);
    expect(await find()).toMatchObject({ name: 'Hall', available: false });
    await choose([handle.id]);
    await expect(play().ended).rejects.toMatchObject({ code: 'no_output' });
    expect(state()).toMatchObject({ [`sound.${handle.id}`]: 'unavailable' });

    // Chosen, it is still known while its integration is disabled, then forgotten with its entry.
    await send('PATCH', '/integrations/fake', { enabled: false });
    expect(await find()).toMatchObject({ name: 'Fake', available: false });
    await send('DELETE', `/entries/${entry}`);
    expect(await find()).toBeUndefined();
    expect(server.storage.devices.listAudioTargets()).toEqual([]);
  });

  it('is silenced before its entry ends', async () => {
    const started = await start();
    const { send, choose, play, entry } = started;
    const stop = vi.fn();
    const { id } = add(started, { key: 'speaker', name: 'Kitchen', play: () => ({ ended: new Promise(() => {}), stop }) });
    await choose([id]);
    const sound = play(new PassThrough());
    await waitFor(() => expect(started.state()).toMatchObject({ [`sound.${id}`]: 'playing' }));
    await send('POST', `/entries/${entry}/reload`);
    await sound.ended;
    expect(stop).toHaveBeenCalled();
    const { audio } = started;
    expect(() => audio.addOutput({ key: 'speaker', name: 'Kitchen', play: () => ({ ended: Promise.resolve(), stop }) })).not.toThrow();
  });
});

describe('The address given to a speaker', () => {
  const interfaces = {
    lo: [{ address: '127.0.0.1', cidr: '127.0.0.1/8', family: 'IPv4' as const, internal: true, netmask: '', mac: '' }],
    vpn: [{ address: '10.8.0.2', cidr: '10.8.0.2/24', family: 'IPv4' as const, internal: false, netmask: '', mac: '' }],
    lan: [{ address: '192.168.1.5', cidr: '192.168.1.5/24', family: 'IPv4' as const, internal: false, netmask: '', mac: '' }],
  };

  it('is on the network of that speaker', () => {
    const everywhere = { address: '::', port: 80, family: 'IPv6' };
    expect(addressFor(everywhere, '192.168.1.77', interfaces)).toBe('http://192.168.1.5:80');
    expect(addressFor(everywhere, undefined, interfaces)).toBe('http://10.8.0.2:80');
    expect(addressFor(everywhere, 'speaker.local', {})).toBe('http://127.0.0.1:80');
    expect(addressFor({ address: 'fd00::5', port: 8080, family: 'IPv6' }, undefined, interfaces)).toBe('http://[fd00::5]:8080');
  });
});

describe('Samples shared by several outputs', () => {

  it('are the same for each, whenever it comes', async () => {
    const source = new PassThrough();
    const shared = new SharedSamples(source, { frameBytes: 4 });
    const early = read(shared.open());
    source.write(SAMPLES.subarray(0, 3));
    source.end(SAMPLES.subarray(3));
    expect(await early).toEqual(SAMPLES);
    expect(await shared.settled).toBeUndefined();
    expect(await read(shared.open(Buffer.from('head')))).toEqual(Buffer.concat([Buffer.from('head'), SAMPLES]));
    expect(shared.length).toBe(SAMPLES.length);
  });

  it('are not made faster than they are heard', async () => {
    let made = 0;
    const source = new Readable({
      read() {
        made += 1;
        this.push(Buffer.alloc(64 * 1024));
      },
    });
    const shared = new SharedSamples(source, { frameBytes: 2 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const ahead = made;
    expect(ahead).toBeLessThan(12);
    const reader = shared.open();
    for (let count = 0; count < 20; count += 1) await new Promise((resolve) => (reader.read() ? resolve(undefined) : reader.once('readable', () => resolve(reader.read()))));
    expect(made).toBeGreaterThan(ahead);
    shared.close();
    expect(source.destroyed).toBe(true);
  });

  it('are given up by who listens no more, not by the others', async () => {
    const source = new PassThrough();
    const shared = new SharedSamples(source, { frameBytes: 2, keptBytes: 256 * 1024 });
    const stuck = shared.open();
    const failed = new Promise<Error>((resolve) => stuck.once('error', resolve));
    stuck.read(1);
    let heard = 0;
    shared.open().on('data', (chunk: Buffer) => (heard += chunk.length));
    for (let count = 0; count < 20; count += 1) {
      source.write(Buffer.alloc(64 * 1024));
      await waitFor(() => expect(heard).toBe((count + 1) * 64 * 1024));
    }
    stuck.resume();
    expect((await failed).message).toBe('Too far behind');
  });
});

describe('The stand-in for tests of integrations', () => {
  it('hears what a device plays, and asks an output to play', async () => {
    const audio = new FakeAudio();
    const device = { id: 'box' } as DeviceHandle;
    const { ended } = audio.play(device, { format: FORMAT, samples: samplesOf() });
    await ended;
    expect(audio.sounds[0]).toMatchObject({ deviceId: 'box', format: FORMAT, isStopped: false, heard: SAMPLES });
    const stopped = audio.play(device, { format: FORMAT, samples: new PassThrough() });
    await stopped.stop();
    expect(audio.sounds[1]!.isStopped).toBe(true);
    const failed = audio.play(device, { format: FORMAT, samples: new PassThrough() });
    audio.sounds[2]!.fail(new AudioError('failed', 'busy'));
    await expect(failed.ended).rejects.toMatchObject({ code: 'failed' });

    const speaker = recorder();
    const handle = audio.addOutput(speaker.output);
    handle.setAvailable(false);
    const output = audio.outputs.get('speaker')!;
    expect(output.isAvailable).toBe(false);
    await (await output.play(SAMPLES)).ended;
    expect(speaker.heard()).toEqual(SAMPLES);
    handle.remove();
    expect(audio.outputs.size).toBe(0);

    // One at a time, as with the server.
    const stop = vi.fn();
    audio.addOutput({ key: 'hall', name: 'Hall', play: () => ({ ended: new Promise(() => {}), stop }) });
    await audio.outputs.get('hall')!.play(SAMPLES);
    expect(stop).not.toHaveBeenCalled();
    await audio.outputs.get('hall')!.play(SAMPLES);
    expect(stop).toHaveBeenCalledOnce();
  });
});
