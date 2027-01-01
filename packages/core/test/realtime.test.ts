import { setTimeout as sleep } from 'node:timers/promises';
import { CommandRefusal, type Capability } from '@nexumplus/sdk';
import { describe, expect, it } from 'vitest';
import type { ServerOptions } from '../src/server.ts';
import type { TopicWriter } from '../src/state/state-store.ts';
import { FakeBox, LEVEL, startWithBoxes } from './fake-integration.ts';
import { connect, onboard, signInAs, startTestServer, type Message } from './helpers.ts';

/** Listening server with a topic that changes every few milliseconds while someone is subscribed. */
async function startWithFastTopic(options: Partial<ServerOptions> = {}) {
  const server = await startTestServer(options);
  const topic = { starts: 0, stops: 0, writes: 0 };
  server.state.define({
    name: 'test/fast',
    permission: 'devices.view',
    intervalMs: 50,
    start: (writer: TopicWriter) => {
      topic.starts += 1;
      const write = () => writer.update({ constant: 'same', counter: (topic.writes += 1) });
      write();
      const timer = setInterval(write, 2);
      return () => {
        topic.stops += 1;
        clearInterval(timer);
      };
    },
  });
  await server.app.listen({ host: '127.0.0.1', port: 0 });
  return { server, topic };
}

const waitFor = async (condition: () => boolean) => {
  const deadline = Date.now() + 2_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('Condition not met in time');
    await sleep(5);
  }
};

describe('WebSocket', () => {
  it('sends a snapshot, then grouped patches with only the changed keys, while subscribed', async () => {
    const { server, topic } = await startWithFastTopic();
    const { cookie } = await onboard(server);
    const client = await connect(server, { cookie });
    expect(topic.starts).toBe(0);

    client.send({ id: 1, type: 'subscribe', topic: 'test/fast' });
    expect(await client.next()).toEqual({ id: 1, type: 'result', ok: true });
    expect(await client.next()).toEqual({
      type: 'snapshot',
      topic: 'test/fast',
      state: { constant: 'same', counter: 1 },
    });

    const startedAt = performance.now();
    const patches: Message[] = [];
    while (performance.now() - startedAt < 500) patches.push(await client.next());
    for (const patch of patches) {
      expect(patch).toEqual({
        type: 'patch',
        topic: 'test/fast',
        changes: { counter: expect.any(Number) },
        removed: [],
      });
    }
    // One patch per 50 ms at most, whatever the machine; and clearly fewer than writes.
    const elapsed = performance.now() - startedAt;
    expect(patches.length).toBeGreaterThan(2);
    expect(patches.length).toBeLessThanOrEqual(elapsed / 50 + 2);
    expect(topic.writes).toBeGreaterThan(patches.length);

    const second = await connect(server, { cookie });
    second.send({ id: 'a', type: 'subscribe', topic: 'test/fast' });
    await second.next();
    expect(topic).toMatchObject({ starts: 1, stops: 0 });

    client.send({ id: 2, type: 'unsubscribe', topic: 'test/fast' });
    await waitFor(() => client.messages.some((message) => message.id === 2));
    expect(topic.stops).toBe(0);
    second.socket.close();
    await waitFor(() => topic.stops === 1);
    const { writes } = topic;
    await sleep(30);
    expect(topic.writes).toBe(writes);
  });

  it('checks the permission of the topic', async () => {
    const { server } = await startWithFastTopic();
    server.state.define({ name: 'test/admin', permission: 'system.manage' });
    const { cookie } = await signInAs(server, 'viewer');
    const client = await connect(server, { cookie });
    client.send({ id: 1, type: 'subscribe', topic: 'test/admin' });
    expect(await client.next()).toMatchObject({ id: 1, ok: false, error: { code: 'forbidden' } });
    client.send({ id: 2, type: 'subscribe', topic: 'nope' });
    expect(await client.next()).toMatchObject({ id: 2, ok: false, error: { code: 'unknown_topic' } });
    client.send({ id: 3, type: 'ping' });
    expect(await client.next()).toEqual({ id: 3, type: 'result', ok: true });
    client.socket.send('not json');
    expect(await client.next()).toMatchObject({ ok: false, error: { code: 'invalid_message' } });
  });

  it('accepts an access token as first message', async () => {
    const { server } = await startWithFastTopic();
    const { id } = await onboard(server);
    const { secret } = server.accounts.createAccessToken(
      server.accounts.openSession(server.accounts.getUser(id)).auth,
      { kind: 'api', name: 'Phone', permissions: ['system.view'] },
    );
    const client = await connect(server);
    client.send({ type: 'auth', token: secret });
    expect(await client.next()).toEqual({ type: 'result', ok: true });
    client.send({ id: 1, type: 'subscribe', topic: 'system/health' });
    expect(await client.next()).toMatchObject({ ok: true });
    expect(await client.next()).toMatchObject({
      type: 'snapshot',
      state: { memoryTotal: expect.any(Number), processRss: expect.any(Number) },
    });
  });

  it('closes a client that does not authenticate, or fails to', async () => {
    const { server } = await startWithFastTopic({ realtime: { authTimeoutMs: 50 } });
    const silent = await connect(server);
    expect(await silent.closed).toBe(4401);

    const wrong = await connect(server);
    wrong.send({ type: 'auth', token: 'nxt_wrong' });
    expect(await wrong.next()).toMatchObject({ ok: false, error: { code: 'invalid_token' } });
    expect(await wrong.closed).toBe(4401);

    const eager = await connect(server);
    eager.send({ id: 1, type: 'subscribe', topic: 'system/health' });
    expect(await eager.next()).toMatchObject({ ok: false, error: { code: 'unauthenticated' } });
    expect(await eager.closed).toBe(4401);
  });

  it('refuses a page from another site, and ignores a cookie sent without origin', async () => {
    const { server } = await startWithFastTopic({ realtime: { authTimeoutMs: 50 } });
    const { cookie } = await onboard(server);
    await expect(connect(server, { cookie, origin: 'http://evil.test' })).rejects.toThrow('403');
    // Same origin as far as the browser can tell, but under a name the server does not have.
    await expect(connect(server, { cookie, origin: 'http://evil.test', host: 'evil.test' })).rejects.toThrow('403');
    const client = await connect(server, { cookie, origin: null });
    expect(await client.closed).toBe(4401);
  });

  it('closes connections whose access ends, and stops what they were watching', async () => {
    const { server, topic } = await startWithFastTopic();
    const boss = await onboard(server);
    const viewer = await signInAs(server, 'viewer');
    const bossClient = await connect(server, { cookie: boss.cookie });
    const viewerClient = await connect(server, { cookie: viewer.cookie });
    viewerClient.send({ id: 1, type: 'subscribe', topic: 'test/fast' });
    await viewerClient.next();

    await server.accounts.updateUser('system', viewer.id, { disabled: true });
    expect(await viewerClient.closed).toBe(4401);
    expect(topic.stops).toBe(1);
    bossClient.send({ id: 1, type: 'ping' });
    expect(await bossClient.next()).toMatchObject({ ok: true });
  });

  it('drops a client that no longer answers', async () => {
    const { server, topic } = await startWithFastTopic({ realtime: { heartbeatMs: 50 } });
    const { cookie } = await onboard(server);
    const client = await connect(server, { cookie });
    client.send({ id: 1, type: 'subscribe', topic: 'test/fast' });
    await client.next();
    await sleep(200);
    expect(topic.stops).toBe(0); // answers pings by itself

    client.socket.pause();
    await waitFor(() => topic.stops === 1);
  });

  it('tells clients when the server stops', async () => {
    const { server, topic } = await startWithFastTopic();
    const { cookie } = await onboard(server);
    const client = await connect(server, { cookie });
    client.send({ id: 1, type: 'subscribe', topic: 'test/fast' });
    await client.next();
    await server.app.close();
    expect(await client.closed).toBe(1001);
    expect(topic.stops).toBe(1);
  });

  it('opens a lock that a general stop left closed, and nothing else', async () => {
    const lock: Capability = {
      key: 'lock',
      name: 'Lock',
      kind: 'toggle',
      role: 'lock',
      sensitivity: 'critical',
      safeValue: false,
      limits: { maxActiveMs: null },
      linkLoss: 'keeps',
      isStopOptional: true,
    };
    const box = new FakeBox({ capabilities: [LEVEL, lock] });
    const { server, cookie, send } = await startWithBoxes([box]);
    box.handle.setAvailable({ capabilities: { level: 0, lock: true } });
    await send('PUT', '/devices/fake_box/general-stop/lock', { keep: true });
    await send('POST', '/safety/stop');
    await server.app.listen({ host: '127.0.0.1', port: 0 });
    const ask = async (as: string, capability: string, value: unknown) => {
      const client = await connect(server, { cookie: as });
      client.send({ id: 1, type: 'command', device: 'fake_box', capability, value });
      return client.next();
    };
    const viewer = (await signInAs(server, 'viewer')).cookie;
    expect(await ask(viewer, 'lock', false)).toMatchObject({ error: { code: 'forbidden' } });
    expect(await ask(cookie, 'lock', true)).toMatchObject({ error: { code: 'general_stop_active' } });
    expect(await ask(cookie, 'level', 0)).toMatchObject({ error: { code: 'general_stop_active' } });
    expect(await ask(cookie, 'lock', false)).toMatchObject({ ok: true, command: { applied: false } });
    expect(await ask(cookie, 'lock', false)).toMatchObject({ error: { code: 'general_stop_active' } });
  });

  it('carries commands and the general stop, with the same rules as the API', async () => {
    const box = new FakeBox();
    const { server, cookie, send } = await startWithBoxes([box]);
    box.handle.setAvailable({ capabilities: { level: 0, light: false } });
    await server.app.listen({ host: '127.0.0.1', port: 0 });
    const client = await connect(server, { cookie });
    const ask = async (message: object) => {
      client.send(message);
      return client.next();
    };
    const command = { type: 'command', device: 'fake_box', capability: 'level' };
    expect(await ask({ id: 1, ...command, value: 95 })).toEqual({
      id: 1,
      type: 'result',
      ok: true,
      command: {
        device: 'fake_box',
        capability: 'level',
        requested: 95,
        applied: 80,
        limited: true,
        limitedBy: 'device',
        durationMs: null,
        delivery: 'confirmed',
      },
    });
    expect(await ask({ id: 2, ...command, value: 101 })).toMatchObject({ id: 2, error: { code: 'value_out_of_range' } });
    expect(await ask({ id: 3, ...command, value: [1] })).toMatchObject({ error: { code: 'invalid_message' } });
    expect(await ask({ id: 4, ...command, value: 1, durationMs: -1 })).toMatchObject({
      error: { code: 'invalid_message' },
    });

    const { answer } = box;
    box.answer = () => Promise.reject(new CommandRefusal('lid_open', 'The lid is open'));
    const refusal = { integration: 'fake', code: 'lid_open' };
    expect(await ask({ id: 5, ...command, value: 1 })).toEqual({
      id: 5,
      type: 'result',
      ok: false,
      error: { code: 'command_refused', message: 'The lid is open', refusal },
    });
    box.answer = answer;

    const pattern = { points: [{ atMs: 0, value: 80 }], durationMs: 60_000, loop: true };
    const playing = { type: 'pattern', device: 'fake_box', capability: 'level' };
    expect(await ask({ id: 10, ...playing, pattern })).toEqual({
      id: 10,
      type: 'result',
      ok: true,
      pattern: { device: 'fake_box', capability: 'level', limited: false, limitedBy: null, durationMs: 60_000, loop: true, delivery: 'confirmed' },
    });
    expect(server.state.read('device/fake_box')).toMatchObject({ 'pattern.level': 'loop' });
    expect(await ask({ id: 11, ...playing, pattern: { points: [] } })).toMatchObject({ error: { code: 'invalid_message' } });
    expect(await ask({ id: 12, ...playing, type: 'end_pattern' })).toEqual({ id: 12, type: 'result', ok: true });
    expect(server.state.read('device/fake_box')).not.toHaveProperty(['pattern.level']);

    const viewer = await connect(server, { cookie: (await signInAs(server, 'viewer')).cookie });
    viewer.send({ id: 1, ...command, value: 5 });
    expect(await viewer.next()).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    viewer.send({ id: 2, type: 'stop' });
    expect(await viewer.next()).toMatchObject({
      id: 2,
      ok: true,
      safety: { active: true, devices: [{ id: 'fake_box', outcome: 'confirmed' }] },
    });
    viewer.send({ id: 3, type: 'release' });
    expect(await viewer.next()).toMatchObject({ ok: false, error: { code: 'forbidden' } });

    expect(await ask({ id: 5, ...command, value: 5 })).toMatchObject({ error: { code: 'general_stop_active' } });
    expect(await ask({ id: 6, type: 'release' })).toMatchObject({ ok: true, safety: { active: false } });
    expect(box.sent.map(({ value }) => value)).toEqual([80, 1, 80, 0, 0, false]);

    // A topic whose device goes away is closed, and can be subscribed to again when it comes back.
    expect(await ask({ id: 7, type: 'subscribe', topic: 'device/fake_box' })).toMatchObject({ ok: true });
    await client.next();
    await send('PATCH', '/integrations/fake', { enabled: false });
    let message = await client.next();
    while (message.type === 'patch') message = await client.next();
    expect(message).toEqual({ type: 'closed', topic: 'device/fake_box' });
    await send('PATCH', '/integrations/fake', { enabled: true });
    expect(await ask({ id: 8, type: 'subscribe', topic: 'device/fake_box' })).toMatchObject({ id: 8, ok: true });
  });
});
