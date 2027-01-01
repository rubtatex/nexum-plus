import type { Capability, CommandResult, DeviceCard, Scalar } from '@nexumplus/core/api-types';
import type { CardCommandResult, CardContext } from '@nexumplus/sdk/card';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, reactive, ref, shallowRef } from 'vue';
import { ApiError } from '../src/api/client.ts';
import { visibleBlocks, type BlockCard } from '../src/cards/blocks.ts';
import { useCardCommands } from '../src/cards/commands.ts';
import { useCardContext } from '../src/cards/context.ts';
import { useCardHost } from '../src/cards/host.ts';
import { CardModules, type CardClass } from '../src/cards/modules.ts';
import { share } from '../src/cards/share.ts';
import { devicesFor, itemsOf, kindsFor, toCard, type CardChoice } from '../src/dashboards/picker.ts';
import { createTranslator, translateDevice } from '../src/integrations/translate.ts';
import { flushPromises } from './flush.ts';
import { fakeDevice } from './live-setup.ts';

const LEVEL: Capability = {
  key: 'level',
  name: 'Level',
  kind: 'level',
  role: 'estim_intensity',
  sensitivity: 'high',
  safeValue: 0,
  min: 0,
  max: 100,
  step: 1,
};
const LOCK: Capability = { key: 'lock', name: 'Lock', kind: 'toggle', role: 'lock', sensitivity: 'critical', safeValue: false };
const REPAIR: Capability = { key: 'repair', name: 'Repair', kind: 'action', role: 'other', sensitivity: 'none', safeValue: null, isPersonOnly: true };

describe('sharing', () => {
  it('keeps every part that is the same, and copies the rest', () => {
    const before = { a: { x: [1, { y: 2 }] }, b: { z: 1 } };
    const live = reactive({ a: { x: [1, { y: 2 }] }, b: { z: 2 } });
    const after = share(before, live);
    expect(after).toEqual({ a: { x: [1, { y: 2 }] }, b: { z: 2 } });
    expect(after.a).toBe(before.a);
    expect(after.b).not.toBe(live.b);
    expect(share(after, reactive({ ...live }))).toBe(after);
  });

  it('sees what was removed, and what became undefined', () => {
    const before = { a: 1, b: 2 };
    expect(share(before, { a: 1 })).toEqual({ a: 1 });
    expect(share({ a: undefined }, { b: undefined })).toEqual({ b: undefined });
    expect(share([1, 2], [1])).toEqual([1]);
    expect(share({ a: 1 }, null)).toBeNull();
  });
});

describe('the modules of custom cards', () => {
  const module = () => ({ default: class extends HTMLElement {} });

  it('are imported and registered once by address', async () => {
    const importer = vi.fn(async () => module());
    const define = vi.spyOn(customElements, 'define');
    const modules = new CardModules(importer);
    const [first, second] = await Promise.all([modules.load('/a.js'), modules.load('/a.js')]);
    expect(second).toBe(first);
    expect(await modules.load('/a.js')).toBe(first);
    expect(importer).toHaveBeenCalledOnce();
    expect(define).toHaveBeenCalledOnce();
    await modules.load('/b.js');
    const names = define.mock.calls.map(([name]) => name);
    expect(new Set(names).size).toBe(2);
    define.mockRestore();
  });

  it.each([{}, { default: () => 1 }, { default: class {} }, { default: 'x' }])('are refused without an element: %o', async (exported) => {
    await expect(new CardModules(async () => exported).load('/a.js')).rejects.toBeInstanceOf(TypeError);
  });

  it('are imported again after a failure', async () => {
    const importer = vi.fn(async (): Promise<{ default?: unknown }> => module()).mockRejectedValueOnce(new TypeError('offline'));
    const modules = new CardModules(importer);
    await expect(modules.load('/a.js')).rejects.toThrow('offline');
    await expect(modules.load('/a.js')).resolves.toBeTypeOf('function');
  });
});

describe('the context of a custom card', () => {
  function start() {
    const device = shallowRef(fakeDevice('box', { capabilities: [LEVEL] }));
    const state = reactive<Record<string, Scalar>>({ name: 'Bedroom', available: true, 'capability.level': 0 });
    const access = ref<{ refusal: null; max: number | null; maxFrom: null }>();
    const language = ref('fr');
    const translate = (text: string) => text;
    const send = vi.fn();
    const context = effectScope().run(() =>
      useCardContext({
        device: () => device.value,
        state: () => state,
        accessTo: () => access.value,
        config: () => undefined,
        language: () => language.value,
        translate: () => translate,
        send,
      }),
    )!;
    return { device, state, access, language, context };
  }

  it('waits until everything is known', () => {
    const { access, context } = start();
    expect(context.value).toBeUndefined();
    access.value = { refusal: null, max: null, maxFrom: null };
    expect(context.value).toMatchObject({ device: { id: 'box', name: 'Bedroom' }, config: {}, language: 'fr' });
  });

  it('is a new object when something changes, in which the rest is the same', () => {
    const { state, access, context } = start();
    access.value = { refusal: null, max: null, maxFrom: null };
    const before = context.value!;
    state['capability.level'] = 10;
    const after = context.value!;
    expect(after).not.toBe(before);
    expect(before.state['capability.level']).toBe(0);
    expect(after.state['capability.level']).toBe(10);
    expect(after.device).toBe(before.device);
    expect(after.access).toBe(before.access);
    expect(after.config).toBe(before.config);
  });

  it('is the same object when nothing changed', () => {
    const { device, access, context } = start();
    access.value = { refusal: null, max: null, maxFrom: null };
    const before = context.value;
    device.value = fakeDevice('box', { capabilities: [{ ...LEVEL }], revision: 2 });
    expect(context.value).toBe(before);
  });

  it('cannot be used to change what the page holds', () => {
    const { state, access, context } = start();
    access.value = { refusal: null, max: null, maxFrom: null };
    (context.value!.state as Record<string, Scalar>).available = false;
    expect(state.available).toBe(true);
  });
});

describe('the host of a custom card', () => {
  const contextOf = (value: number) => ({ state: { value } }) as unknown as CardContext;
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  afterEach(() => errors.mockClear());

  function start(Card: CardClass | Promise<CardClass>) {
    const context = shallowRef<CardContext>();
    const place = shallowRef<HTMLElement | null>(document.createElement('div'));
    const scope = effectScope();
    const load = vi.fn(async () => Card);
    const { failed } = scope.run(() => useCardHost({ module: '/a.js', context: () => context.value, place, modules: { load } }))!;
    return { context, place, scope, failed };
  }
  function define(make: () => CardClass): CardClass {
    const Card = make();
    customElements.define(`test-card-${Math.random().toString(36).slice(2)}`, Card);
    return Card;
  }
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
  };

  it('gives the context before the element is in the page, then each new one to the same element', async () => {
    const seen: [unknown, boolean][] = [];
    const Card = define(
      () =>
        class extends HTMLElement {
          set context(context: CardContext) {
            seen.push([context, this.parentNode !== null]);
          }
        },
    );
    const { context, place, scope } = start(Card);
    await settle();
    expect(place.value!.children).toHaveLength(0);
    const [first, second] = [contextOf(1), contextOf(2)];
    context.value = first;
    await settle();
    const element = place.value!.firstElementChild as HTMLElement;
    context.value = second;
    await settle();
    expect(seen).toEqual([
      [first, false],
      [second, true],
    ]);
    expect(place.value!.firstElementChild).toBe(element);
    for (const name of ['accent', 'muted', 'outline', 'raised']) {
      expect(element.style.getPropertyValue(`--nexum-${name}`)).toBe(`rgb(var(--v-theme-${name}))`);
    }
    scope.stop();
    expect(place.value!.children).toHaveLength(0);
  });

  it('fails when the module cannot be loaded', async () => {
    const { failed } = start(Promise.reject(new TypeError('offline')));
    await settle();
    expect(failed.value).toBe(true);
    expect(errors).toHaveBeenCalledOnce();
  });

  it('fails when the constructor does', async () => {
    const Card = define(
      () =>
        class extends HTMLElement {
          context!: CardContext;
          constructor() {
            super();
            throw new Error('broken');
          }
        },
    );
    const { context, failed, place } = start(Card);
    context.value = contextOf(1);
    await settle();
    expect(failed.value).toBe(true);
    expect(place.value!.children).toHaveLength(0);
  });

  it('fails when a later context is not accepted, and takes the element away', async () => {
    const Card = define(
      () =>
        class extends HTMLElement {
          set context({ state }: CardContext) {
            if (state.value === 2) throw new Error('broken');
          }
        },
    );
    const { context, failed, place } = start(Card);
    context.value = contextOf(1);
    await settle();
    expect(failed.value).toBe(false);
    context.value = contextOf(2);
    await settle();
    expect(failed.value).toBe(true);
    expect(place.value!.children).toHaveLength(0);
    context.value = contextOf(3);
    await settle();
    expect(place.value!.children).toHaveLength(0);
  });
});

describe('the commands of a custom card', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function start() {
    const blocked = ref<string>();
    const values = reactive<Record<string, Scalar>>({ level: 0, lock: false });
    const send = vi.fn(
      async (capability: string, value: Scalar, durationMs: number | undefined): Promise<CommandResult> => ({
        device: 'box',
        capability,
        requested: value,
        applied: value,
        limited: false,
        limitedBy: null,
        durationMs: durationMs ?? null,
        delivery: 'confirmed',
      }),
    );
    const answers: ((isWanted: boolean) => void)[] = [];
    const confirm = vi.fn(() => new Promise<boolean>((resolve) => void answers.push(resolve)));
    const scope = effectScope();
    const command = scope.run(() =>
      useCardCommands({
        capability: (key) => [LEVEL, LOCK, REPAIR].find((capability) => capability.key === key),
        blocked: () => blocked.value,
        value: (key) => values[key] ?? null,
        maxRise: () => null,
        send,
        confirm,
        errorText: ({ code }) => `<${code}>`,
      }),
    )!;
    return { blocked, send, confirm, answers, scope, command };
  }
  const codeOf = (command: Promise<CardCommandResult>) =>
    command.then(
      () => undefined,
      (error: { code: string }) => error.code,
    );

  it('go out as those of a slider: the first at once, then the latest only', async () => {
    const { command, send } = start();
    const all = [10, 20, 30].map((value) => command({ capability: 'level', value }));
    await vi.advanceTimersByTimeAsync(500);
    expect(send.mock.calls.map(([, value]) => value)).toEqual([10, 30]);
    expect((await Promise.all(all)).map(({ delivery }) => delivery)).toEqual(['confirmed', 'superseded', 'confirmed']);
  });

  it('are not sent while the device cannot be driven', async () => {
    const { command, send, blocked } = start();
    blocked.value = 'general_stop_active';
    await expect(command({ capability: 'level', value: 10 })).rejects.toMatchObject({
      code: 'general_stop_active',
      message: '<general_stop_active>',
    });
    expect(await codeOf(command({ capability: 'other', value: 1 }))).toBe('unknown_capability');
    expect(send).not.toHaveBeenCalled();
  });

  it('are dropped when a stop comes while they wait for their turn', async () => {
    const { command, send, blocked } = start();
    const first = command({ capability: 'level', value: 10 });
    const second = codeOf(command({ capability: 'level', value: 90 }));
    blocked.value = 'general_stop_active';
    await vi.advanceTimersByTimeAsync(500);
    await first;
    expect(await second).toBe('cancelled');
    expect(send.mock.calls.map(([, value]) => value)).toEqual([10]);
  });

  it('are asked first on what only a person may do, however harmless', async () => {
    const { command, send, confirm, answers } = start();
    const wanted = command({ capability: 'repair' });
    await flushPromises();
    expect(confirm).toHaveBeenCalledExactlyOnceWith(REPAIR, null);
    expect(send).not.toHaveBeenCalled();
    answers[0]!(true);
    await wanted;
    expect(send).toHaveBeenCalledExactlyOnceWith('repair', null, undefined);
  });

  it('are asked first on something critical', async () => {
    const { command, send, confirm, answers } = start();
    const refused = codeOf(command({ capability: 'lock', value: true }));
    await flushPromises();
    expect(confirm).toHaveBeenCalledExactlyOnceWith(LOCK, true);
    // One question at a time.
    expect(await codeOf(command({ capability: 'lock', value: true }))).toBe('cancelled');
    answers[0]!(false);
    expect(await refused).toBe('cancelled');
    expect(send).not.toHaveBeenCalled();

    const wanted = command({ capability: 'lock', value: true });
    await flushPromises();
    answers[1]!(true);
    await flushPromises();
    expect((await wanted).applied).toBe(true);
    expect(send).toHaveBeenCalledExactlyOnceWith('lock', true, undefined);
  });

  it('are not sent when the device was lost while the question was open', async () => {
    const { command, send, blocked, answers } = start();
    const result = codeOf(command({ capability: 'lock', value: true }));
    await flushPromises();
    blocked.value = 'device_unavailable';
    answers[0]!(true);
    expect(await result).toBe('device_unavailable');
    expect(send).not.toHaveBeenCalled();
  });

  it('say so when the server does not answer', async () => {
    const { command, send } = start();
    send.mockRejectedValueOnce(new ApiError(0, 'unreachable', 'No'));
    expect(await codeOf(command({ capability: 'level', value: 10 }))).toBe('disconnected');
  });

  it('end with the card', async () => {
    const { command, send, scope } = start();
    scope.stop();
    expect(await codeOf(command({ capability: 'level', value: 10 }))).toBe('cancelled');
    expect(send).not.toHaveBeenCalled();
  });
});

const BLOCKS: BlockCard = {
  type: 'blocks',
  key: 'outputs',
  name: 'Outputs',
  blocks: [
    { type: 'heading', text: 'Mode' },
    { type: 'group', title: 'Channels', blocks: [{ type: 'capabilities', capabilities: ['level'] }] },
    { type: 'capabilities', capabilities: ['level', 'lock'] },
  ],
};

describe('a card made of blocks', () => {
  it('shows what has an effect now, and no group without anything in it', () => {
    expect(visibleBlocks(BLOCKS.blocks, (key) => key !== 'level')).toEqual([
      { type: 'heading', text: 'Mode' },
      { type: 'capabilities', capabilities: ['lock'] },
    ]);
  });

  it('is translated with its device', () => {
    const custom: DeviceCard = { type: 'custom', key: 'dial', name: 'Mode', module: '/dial.js' };
    const french = createTranslator({ Outputs: 'Sorties', Channels: 'Canaux', Mode: 'Régime' });
    const { cards } = translateDevice(fakeDevice('box', { cards: [BLOCKS, custom] }), french);
    expect(cards[0]).toMatchObject({ name: 'Sorties', blocks: [{ text: 'Régime' }, { title: 'Canaux' }, {}] });
    expect(cards[1]).toEqual({ ...custom, name: 'Régime' });
  });
});

describe('choosing a card', () => {
  const box = fakeDevice('box', {
    capabilities: [LEVEL],
    attributes: [{ key: 'battery', name: 'Battery', kind: 'number', role: 'battery' }],
    cards: [BLOCKS],
  });
  const plain = fakeDevice('plain');
  const choice: CardChoice = { kind: 'device', device: '', brought: '', title: '', items: [], automation: '' };

  it('offers the kinds and the devices that have something for them', () => {
    expect(kindsFor([plain], 0)).toEqual(['device']);
    expect(kindsFor([plain, box], 0)).toEqual(['device', 'controls', 'values', 'integration']);
    expect(kindsFor([plain], 1)).toEqual(['device', 'automation']);
    expect(devicesFor('controls', [plain, box])).toEqual([box]);
  });

  it('gives no card until everything is chosen', () => {
    expect(toCard(choice)).toBeUndefined();
    expect(toCard({ ...choice, kind: 'integration', device: 'box' })).toBeUndefined();
    expect(toCard({ ...choice, kind: 'controls', device: 'box' })).toBeUndefined();
    expect(toCard({ ...choice, device: 'box' })).toEqual({ type: 'device', size: 'normal', device: 'box', missing: null });
  });

  it('keeps the width of a card whose items change', () => {
    const items = itemsOf('controls', box);
    const from = { type: 'controls', size: 'wide', items: [] } as const;
    expect(toCard({ ...choice, kind: 'controls', title: ' Power ', items }, { ...from, items: [] })).toEqual({
      type: 'controls',
      size: 'wide',
      title: 'Power',
      items: [{ device: 'box', capability: 'level', missing: null }],
    });
  });
});
