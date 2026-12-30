// @vitest-environment happy-dom
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CardContext, CardElement } from '@nexumplus/sdk/card';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeBox } from '../src/descriptors.ts';

/** Loaded like the interface does: by its address, without a build. */
const MODULE = pathToFileURL(join(import.meta.dirname, '../cards/dial.js')).href;

/** What Node knows nothing of. */
interface Shown extends CardElement {
  shadowRoot: { querySelector(selector: string): Record<string, unknown> & { dispatchEvent(event: Event): void } };
  remove(): void;
}
const page = globalThis as unknown as {
  customElements: { define(name: string, element: unknown): void };
  document: { createElement(name: string): Shown; body: { append(element: Shown): void } };
};

const { name, attributes = [], capabilities = [] } = describeBox('id', { name: 'Box', channels: 2, lock: false });

function contextOf(changes: Partial<CardContext> = {}): CardContext {
  return {
    device: { id: 'box', name, info: {}, attributes, capabilities },
    state: { available: true, 'capability.rotation': 20 },
    access: { rotation: { refusal: null, max: 50, maxFrom: 'device' } },
    config: {},
    language: 'en',
    translate: (text) => text,
    send: vi.fn(() => new Promise<never>(() => {})),
    ...changes,
  };
}

let count = 0;
async function show(context: CardContext) {
  const { default: Card } = (await import(MODULE)) as { default: object };
  const tag = `card-${(count += 1)}`;
  // A class can only be registered once.
  page.customElements.define(tag, class extends (Card as new () => object) {});
  const card = page.document.createElement(tag);
  card.context = context;
  page.document.body.append(card);
  const find = (selector: string) => card.shadowRoot.querySelector(selector);
  const turn = (value: number) => {
    find('input').value = String(value);
    find('input').dispatchEvent(new Event('input'));
  };
  return { card, find, turn };
}

describe('The dial of the virtual box', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('shows what the box reports, within what the caller may ask for', async () => {
    const { card, find } = await show(contextOf());
    expect(find('output').textContent).toBe('20 %');
    expect(find('input')).toMatchObject({ min: '-50', max: '50', value: '20', disabled: false });

    card.context = contextOf({ access: { rotation: { refusal: 'forbidden', max: 50, maxFrom: 'device' } } });
    expect(find('input').disabled).toBe(true);
    expect(find('p').textContent).toBe('Not allowed');
    card.context = contextOf({ state: { available: false, 'capability.rotation': null } });
    expect(find('output').textContent).toBe('–');
    expect(find('p').textContent).toBe('Unreachable');
    expect(() => (card.context = contextOf({ device: { id: 'x', name, info: {}, attributes, capabilities: [] } }))).toThrow();
  });

  it('sends the latest value ten times a second at most, and nothing once it is gone', async () => {
    const send = vi.fn<CardContext['send']>(() => new Promise<never>(() => {}));
    const { card, turn } = await show(contextOf({ send }));
    for (const value of [25, 30]) turn(value);
    await vi.advanceTimersByTimeAsync(0);
    for (const value of [35, 40]) turn(value);
    await vi.advanceTimersByTimeAsync(50);
    expect(send.mock.calls).toEqual([[{ capability: 'rotation', value: 30 }]]);
    await vi.advanceTimersByTimeAsync(60);
    expect(send.mock.calls.at(-1)).toEqual([{ capability: 'rotation', value: 40 }]);
    turn(45);
    card.remove();
    await vi.advanceTimersByTimeAsync(200);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('says why a command was refused, and goes back to what is reported', async () => {
    const refusal = Object.assign(new Error('Everything is stopped'), { code: 'general_stop_active' });
    const { find, turn } = await show(contextOf({ send: () => Promise.reject(refusal) }));
    turn(35);
    expect(find('output').textContent).toBe('35 %');
    await vi.advanceTimersByTimeAsync(0);
    expect(find('output').textContent).toBe('20 %');
    expect(find('p').textContent).toBe('Everything is stopped');
  });
});
