import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeviceCard } from '@nexumplus/sdk';
import type { CardAccess, CardCommandResult, CardDevice } from '@nexumplus/sdk/card';
import { describe, expect, expectTypeOf, it, onTestFinished } from 'vitest';
import type { CommandResult, Device } from '../src/api/types.ts';
import { parseDescriptor } from '../src/devices/descriptor.ts';
import { DESCRIPTOR, FakeBox, FIXTURES, startWithBoxes } from './fake-integration.ts';
import { browser, HOST, signInAs, withToken } from './helpers.ts';

const refused = (status: number, code: string) => ({ status, body: { error: { code } } });

const PANEL = 'export default class extends HTMLElement {}\n';

const BLOCKS: DeviceCard = {
  type: 'blocks',
  key: 'main',
  name: 'Main',
  blocks: [
    { type: 'heading', text: 'Outputs' },
    { type: 'group', title: 'All', blocks: [{ type: 'capabilities', layout: 'row', capabilities: ['level', 'light'] }] },
    { type: 'attributes', attributes: ['battery'] },
    { type: 'text', text: 'Careful' },
  ],
};

/** The fake integration, with custom cards, one of which is behind a link that leads out of its folder. */
function installCards(manifest: object = {}) {
  const root = mkdtempSync(join(tmpdir(), 'nexum-cards-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'integrations', 'fake');
  cpSync(join(FIXTURES, 'fake'), path, { recursive: true });
  mkdirSync(join(path, 'cards'));
  mkdirSync(join(path, 'big.js'));
  mkdirSync(join(root, 'outside'));
  writeFileSync(join(path, 'cards', 'panel.js'), PANEL);
  writeFileSync(join(path, 'cards', 'undeclared.js'), 'secret');
  writeFileSync(join(path, 'cards', 'huge.js'), ' '.repeat(1024 * 1024 + 1));
  writeFileSync(join(root, 'outside', 'secret.js'), 'secret');
  // A junction needs no right on Windows; elsewhere it is an ordinary link.
  symlinkSync(join(root, 'outside'), join(path, 'linked'), 'junction');
  symlinkSync(join(path, 'cards'), join(path, 'inside'), 'junction');
  const card = (key: string, module: string) => ({ key, name: `The ${key}`, module });
  const cards = [
    card('panel', 'cards/panel.js'),
    card('linked', 'linked/secret.js'),
    card('inside', 'inside/undeclared.js'),
    card('gone', 'cards/gone.js'),
    card('folder', 'big.js'),
    card('huge', 'cards/huge.js'),
  ];
  const before = JSON.parse(readFileSync(join(path, 'manifest.json'), 'utf8')) as object;
  writeFileSync(join(path, 'manifest.json'), JSON.stringify({ ...before, version: '1.0.0+b 1', cards, ...manifest }));
  return join(root, 'integrations');
}

const MODULE = '/integrations/fake/cards/panel?version=1.0.0%2Bb%201';

async function start(cards: DeviceCard[] = [BLOCKS, { type: 'custom', key: 'panel' }]) {
  const box = new FakeBox({ cards });
  const started = await startWithBoxes([box], { integrationsPath: installCards() });
  const get = (url: string, headers: object = { cookie: started.cookie }) =>
    started.server.app.inject({ url: `/api/v1${url}`, headers: { host: HOST, ...headers } });
  return { ...started, box, get };
}

describe('the cards of a device', () => {
  it('are described with it, with the name and the address of the custom ones', async () => {
    const { send, box } = await start();
    const listed = (await send('GET', '/devices')).body[0];
    expect(listed.cards).toEqual([BLOCKS, { type: 'custom', key: 'panel', name: 'The panel', module: `/api/v1${MODULE}` }]);

    // They change with the description, and disturb nothing under way.
    box.handle.setAvailable({ capabilities: { level: 5 } });
    box.handle.describe({ ...box.descriptor, cards: [] });
    const { revision, cards } = (await send('GET', '/devices/fake_box')).body;
    expect({ revision, cards }).toEqual({ revision: listed.revision + 1, cards: [] });
    expect((await send('GET', '/devices/fake_box/state')).body).toMatchObject({ 'capability.level': 5 });
    // Another description would send the light to its safe value again.
    expect(box.sent.filter(({ capability }) => capability === 'light')).toHaveLength(1);
  });

  it('can be put on a dashboard, with a config of a reasonable size', async () => {
    const { send, box } = await start();
    const card = (key: string, config?: object) => ({ type: 'integration', size: 'wide', device: 'fake_box', card: key, ...(config && { config }) });
    const put = async (...cards: object[]) => {
      const { revision } = (await send('GET', '/dashboards/home')).body;
      return send('PUT', '/dashboards/home/layout', { revision, sections: [{ cards }] });
    };
    const config = { color: '#ff0000', nested: { list: [1, null, { deep: true }] } };
    const { status, body } = await put(card('main'), card('panel', config));
    expect(status).toBe(200);
    expect(body.sections[0].cards).toEqual([{ ...card('main'), missing: null }, { ...card('panel', config), missing: null }]);
    expect(await put(card('panel', { text: 'x'.repeat(8 * 1024) }))).toMatchObject({
      status: 400,
      body: { error: { code: 'config_too_large', path: '/sections/0/cards/0/config' } },
    });
    expect(await put({ ...card('panel'), config: 'text' })).toMatchObject(refused(400, 'invalid_request'));

    box.handle.describe({ ...box.descriptor, cards: [BLOCKS] });
    expect((await send('GET', '/dashboards/home')).body.sections[0].cards).toMatchObject([{ missing: null }, { missing: 'card' }]);
    box.handle.describe(box.descriptor);
    expect((await send('GET', '/dashboards/home')).body).toEqual(body);
  });

  it('are refused when they name what the device does not have, or anything but blocks', () => {
    const parse = (...cards: unknown[]) => parseDescriptor({ ...DESCRIPTOR, cards });
    const blocks = (...list: unknown[]) => ({ ...BLOCKS, blocks: list });
    expect(parse(BLOCKS, { type: 'custom', key: 'panel' }).cards).toHaveLength(2);
    expect(() => parse(BLOCKS, { type: 'custom', key: 'main' })).toThrow('Duplicate card');
    const group = { type: 'group', blocks: [{ type: 'capabilities', capabilities: ['battery'] }] };
    expect(() => parse(blocks(group))).toThrow('no "battery" among its capabilities');
    expect(() => parse(blocks({ type: 'attributes', attributes: ['level'] }))).toThrow('no "level" among its attributes');
    for (const block of [
      { type: 'button', text: 'x' },
      { type: 'text', text: 'x', url: 'https://example.com' },
      { type: 'text', text: '' },
      { type: 'capabilities', capabilities: [] },
      { type: 'capabilities', capabilities: ['level', 'level'] },
      { type: 'capabilities', capabilities: ['level'], layout: 'grid' },
      { type: 'capabilities', capabilities: ['level'], onClick: 'x' },
      { type: 'group', blocks: [{ type: 'group', blocks: [{ type: 'text', text: 'x' }] }] },
    ]) {
      expect(() => parse(blocks(block)), JSON.stringify(block)).toThrow('Invalid device description');
    }
    expect(() => parse(blocks())).toThrow('Invalid device description');
    expect(() => parse({ ...BLOCKS, script: 'x' })).toThrow('Invalid device description');
    expect(() => parse(blocks(...Array.from({ length: 33 }, () => ({ type: 'text', text: 'x' }))))).toThrow();
  });

  it('must be in the manifest when they are custom', async () => {
    const { entry } = await start([{ type: 'custom', key: 'nope' }]);
    expect(entry).toMatchObject({ status: 'failed', error: 'Card "nope" is not among the "cards" of the manifest' });
  });

  // One server for each: it takes a while on a busy machine.
  it('cannot come from anywhere but a file of the integration', { timeout: 20_000 }, async () => {
    const card = { key: 'x', name: 'X' };
    for (const module of [
      '../other/x.js', 'a/../../x.js', './x.js', '/etc/x.js', 'C:/x.js', 'a\\x.js', '.hidden/x.js', '.x.js', 'a//x.js',
      'x.html', 'x.js/', 'x', 'https://example.com/x.js', 'x.js?y', 'a%2fx.js',
    ]) {
      const { send } = await startWithManifest({ cards: [{ ...card, module }] });
      expect((await send('GET', '/integrations')).body, module).toEqual([]);
    }
    for (const cards of [[{ ...card, module: 'x.js' }, { ...card, module: 'y.js' }], [{ ...card, module: 'x.js', more: 1 }]]) {
      expect((await (await startWithManifest({ cards })).send('GET', '/integrations')).body).toEqual([]);
    }
    const accepted = await startWithManifest({ cards: [{ ...card, module: 'dist/cards/my-card_2.min.mjs' }] });
    expect((await accepted.send('GET', '/integrations')).body).toHaveLength(1);
  });
});

const startWithManifest = (manifest: object) =>
  startWithBoxes([new FakeBox()], { integrationsPath: installCards(manifest) });

describe('the module of a custom card', () => {
  it('is served as JavaScript, for good while the version is the present one', async () => {
    const { get } = await start();
    const response = await get(MODULE);
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe(PANEL);
    expect(response.headers).toMatchObject({
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'",
    });
    for (const url of ['/integrations/fake/cards/panel', '/integrations/fake/cards/panel?version=0.9']) {
      const other = await get(url);
      expect([other.statusCode, other.headers['cache-control']], url).toEqual([200, 'no-cache']);
    }
  });

  it('is the only thing of the folder that is served', async () => {
    const { get } = await start();
    const code = async (url: string) => {
      const response = await get(url);
      return [response.statusCode, response.json().error.code] as unknown;
    };
    for (const key of ['linked', 'inside', 'gone', 'folder', 'huge']) {
      expect(await code(`/integrations/fake/cards/${key}`), key).toEqual([404, 'card_file_missing']);
    }
    for (const key of ['undeclared', 'undeclared.js', 'panel.js', '..%2fmanifest.json', '..%2f..%2f..%2fpackage.json', '__proto__']) {
      expect(await code(`/integrations/fake/cards/${key}`), key).toEqual([404, 'unknown_card']);
    }
    for (const url of ['/integrations/fake/cards/../manifest.json', '/integrations/fake/manifest.json', '/integrations/fake/cards/panel/x']) {
      expect((await get(url)).statusCode, url).toBe(404);
    }
    expect(await code('/integrations/..%2ffake/cards/panel')).toEqual([404, 'unknown_integration']);
  });

  it('is for those who see devices, while the integration is enabled', async () => {
    const { get, send, server } = await start();
    expect((await get(MODULE, {})).statusCode).toBe(401);
    const { cookie } = await signInAs(server, 'viewer');
    expect((await get(MODULE, { cookie })).statusCode).toBe(200);
    const { token } = (await browser(server, cookie)('POST', '/auth/tokens', { kind: 'api', name: 'x', permissions: ['system.view'] })).body;
    expect(await withToken(server, token)('GET', MODULE)).toMatchObject(refused(403, 'forbidden'));

    await send('PATCH', '/integrations/fake', { enabled: false });
    const disabled = await get(MODULE);
    expect([disabled.statusCode, disabled.json().error.code]).toEqual([409, 'integration_disabled']);
    expect(disabled.headers['cache-control']).toBe('no-store');
  });
});

it('what the interface gives to a custom card is what the API gives', () => {
  expectTypeOf<Device>().toExtend<CardDevice>();
  expectTypeOf<CommandResult>().toExtend<CardCommandResult>();
  expectTypeOf<Omit<Device['access']['capabilities'][number], 'capability'>>().toEqualTypeOf<{ -readonly [Key in keyof CardAccess]: CardAccess[Key] }>();
});
