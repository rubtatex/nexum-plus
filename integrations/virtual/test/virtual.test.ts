import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FlowResult, FormValues, IntegrationManifest } from '@nexumplus/sdk';
import { textsOf } from '@nexumplus/sdk/testing';
import { FakeAudioSystem, startTestCore } from '@nexumplus/core/testing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { describeBox, describeSimulator } from '../src/descriptors.ts';

const ROOT = new URL('../', import.meta.url);
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, ROOT), 'utf8')) as unknown;

async function start(sound?: FakeAudioSystem) {
  const core = await startTestCore({ integrationsPath: fileURLToPath(new URL('../', ROOT)), ...(sound && { audio: { system: sound } }) });
  onTestFinished(core.close);
  return core;
}

const ANSWERS: FormValues[] = [{ name: 'Box' }, { channels: '2', lock: true }];

async function startWithBox(sound?: FakeAudioSystem) {
  const core = await start(sound);
  await core.configure('virtual', ANSWERS);
  return core;
}

describe('The virtual integration', () => {
  it('has every text in French and German', async () => {
    const core = await start();
    const steps: FlowResult[] = [];
    for (const answers of [[], ANSWERS.slice(0, 1), ANSWERS, ANSWERS]) {
      const view = await core.configure('virtual', answers);
      if (view.type === 'form') steps.push(view);
    }
    expect(steps.at(-1)).toMatchObject({ errors: [{ code: 'name_taken' }] });

    const data = { name: 'Box', channels: 4, lock: true };
    const manifest = readJson('manifest.json') as IntegrationManifest;
    const texts = [...textsOf(manifest, describeBox('id', data), describeSimulator('id', data), ...steps), 'Virtual speaker'];
    for (const language of ['fr', 'de']) {
      const translations = readJson(`translations/${language}.json`) as Record<string, string>;
      const isTranslated = (text: string) => text.replace(/^Channel [A-D]$/, 'Channel {letter}') in translations;
      expect(texts.filter((text) => !isTranslated(text)), language).toEqual([]);
    }
  });

  it('brings a card made of blocks and a custom one, for the box only', async () => {
    const { server } = await startWithBox();
    const cardsOf = (id: string) => server.cards.of('virtual', server.devices.get(id).descriptor);
    expect(cardsOf('box')).toMatchObject([{ type: 'blocks', key: 'outputs' }, { type: 'custom', key: 'dial', name: 'Rotation dial' }]);
    expect(cardsOf('box_simulator')).toEqual([]);
    expect((await server.cards.readModule('virtual', 'dial')).toString()).toContain('export default class');
  });

  it('plays a pattern on a channel, and stops it with everything else', async () => {
    const core = await startWithBox();
    const points = [{ atMs: 0, value: 20 }, { atMs: 200, value: 40 }];
    expect(await core.play('box', 'channel_a', { points, loop: true })).toMatchObject({ delivery: 'confirmed' });
    expect(core.state('box')).toMatchObject({ 'pattern.channel_a': 'loop' });
    await vi.waitFor(() => expect(core.state('box')['capability.channel_a']).toBeGreaterThan(10));

    await core.stop();
    expect(core.state('box')).toMatchObject({ 'capability.channel_a': 0 });
    expect(core.state('box')).not.toHaveProperty('pattern.channel_a');
  });

  it('beeps where its sounds are heard, and tells what its speaker heard', async () => {
    const sound = new FakeAudioSystem();
    const core = await startWithBox(sound);
    const speaker = core.server.audio.list().find(({ kind }) => kind === 'integration')!;
    expect(speaker).toMatchObject({ name: 'Virtual speaker', available: true });
    core.server.audio.setDeviceTargets('box', ['server:default', speaker.id]);
    const heard = () => core.state('box_simulator');
    expect(heard()).toMatchObject({ 'attribute.speaker': 'silent', 'attribute.sounds': 0 });

    await core.send('box', 'beep', undefined, 300);
    await vi.waitFor(() => expect(heard()).toMatchObject({ 'attribute.speaker': 'playing' }));
    await vi.waitFor(() => expect(heard()).toMatchObject({ 'attribute.speaker': 'silent', 'attribute.sounds': 1, 'attribute.sound_length': 0.3 }));
    expect(sound.played[0]!.received).toHaveLength(9_600);

    // Longer than this test, unless it is stopped.
    await core.send('box', 'beep', undefined, 2_000);
    await vi.waitFor(() => expect(heard()).toMatchObject({ 'attribute.speaker': 'playing' }));
    await core.stop();
    expect(heard()).toMatchObject({ 'attribute.speaker': 'silent', 'attribute.sounds': 2 });
  });

  it('has its battery changed by a person', async () => {
    const core = await startWithBox();
    expect(core.state('box')).toMatchObject({ 'attribute.battery': 87 });
    await core.send('box_simulator', 'change_battery');
    expect(core.state('box')).toMatchObject({ 'attribute.battery': 100 });
  });

  it('opens its lock at a general stop, unless told to leave it', async () => {
    const core = await startWithBox();
    await core.send('box', 'lock', true);
    expect((await core.stop()).devices).toContainEqual({ id: 'box', outcome: 'confirmed', kept: [] });
    expect(core.state('box')).toMatchObject({ 'capability.lock': false });

    core.release();
    core.server.devices.setKeptAtStop('box', 'lock', true);
    await core.send('box', 'lock', true);
    expect((await core.stop()).devices).toContainEqual({
      id: 'box',
      outcome: 'confirmed',
      kept: [{ capability: 'lock', value: true }],
    });
    expect(core.state('box')).toMatchObject({ 'capability.lock': true, 'capability.channel_a': 0 });
  });
});
