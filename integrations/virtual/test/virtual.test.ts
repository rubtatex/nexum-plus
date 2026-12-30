import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FlowResult, FormValues, IntegrationManifest } from '@nexumplus/sdk';
import { textsOf } from '@nexumplus/sdk/testing';
import { startTestCore } from '@nexumplus/core/testing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { describeBox, describeSimulator } from '../src/descriptors.ts';

const ROOT = new URL('../', import.meta.url);
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, ROOT), 'utf8')) as unknown;

async function start() {
  const core = await startTestCore({ integrationsPath: fileURLToPath(new URL('../', ROOT)) });
  onTestFinished(core.close);
  return core;
}

const ANSWERS: FormValues[] = [{ name: 'Box' }, { channels: '2', lock: true }];

async function startWithBox() {
  const core = await start();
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
    const texts = textsOf(manifest, describeBox('id', data), describeSimulator('id', data), ...steps);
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
