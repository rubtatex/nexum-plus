import { DASHBOARD_LIMITS } from '@nexumplus/core/api-limits';
import type { DashboardCard, DashboardSection } from '@nexumplus/core/api-types';
import { describe, expect, it } from 'vitest';
import {
  addCard,
  canMoveCard,
  changeCard,
  devicesOf,
  hasRoom,
  isSameDraft,
  moveCard,
  moveSection,
  placeOf,
  presentSections,
  removeCard,
  removeSection,
  sendCard,
  setSectionTitle,
  toDraft,
  toRequest,
  toRuns,
  updateMissing,
  withKeys,
  type KeyedSection,
} from '../src/dashboards/layout.ts';

const device = (id: string, changes: Partial<Extract<DashboardCard, { type: 'device' }>> = {}): DashboardCard => ({
  type: 'device',
  size: 'normal',
  device: id,
  missing: null,
  ...changes,
});
const section = (title: string | undefined, ...ids: string[]): DashboardSection => ({
  ...(title !== undefined && { title }),
  cards: ids.map((id) => device(id)),
});
/** What a draft holds, by section. */
const shape = (draft: readonly KeyedSection[]) =>
  draft.map(({ cards }) => cards.map(({ card }) => ('device' in card ? card.device : card.type)).join(' '));
const keyOf = (draft: readonly KeyedSection[], section: number, card: number) => draft[section]!.cards[card]!.key;

describe('keys', () => {
  it('stay the same when the layout is read again, and tell apart cards that show the same', () => {
    const sections = [section('One', 'a', 'a', 'b')];
    const keys = withKeys(sections)[0]!.cards.map(({ key }) => key);
    expect(new Set(keys).size).toBe(3);
    const wide = [{ cards: [device('a', { size: 'wide', missing: 'device' }), device('a'), device('b')] }];
    expect(withKeys(wide)[0]!.cards.map(({ key }) => key)).toEqual(keys);
  });
});

describe('looking at a layout', () => {
  const mixed: DashboardSection[] = [
    { title: 'Gone', cards: [device('gone', { missing: 'device' })] },
    {
      cards: [
        {
          type: 'controls',
          size: 'normal',
          items: [
            { device: 'a', capability: 'level', missing: null },
            { device: 'a', capability: 'old', missing: 'capability' },
            { device: 'hidden', capability: 'level', missing: null },
          ],
        },
        { type: 'values', size: 'normal', items: [{ device: 'a', attribute: 'old', missing: 'attribute' }] },
        device('hidden'),
      ],
    },
  ];

  it('leaves out what is missing, with the cards and the sections that held nothing else', () => {
    const shown = presentSections(withKeys(mixed), (id) => id !== 'hidden');
    expect(toRequest(shown)).toEqual([
      { cards: [{ type: 'controls', size: 'normal', items: [{ device: 'a', capability: 'level' }] }] },
    ]);
  });

  it('names each device once', () => {
    expect(devicesOf(withKeys(mixed))).toEqual(['gone', 'a', 'hidden']);
  });

  it('groups the items that follow one another on a device, in the order chosen', () => {
    const item = (id: string, capability: string) => ({ device: id, capability, missing: null });
    const runs = toRuns([item('a', '1'), item('a', '2'), item('b', '1'), item('a', '3')]);
    expect(runs.map(({ device: id, items }) => [id, items.length])).toEqual([
      ['a', 2],
      ['b', 1],
      ['a', 1],
    ]);
  });
});

describe('a draft', () => {
  it('starts from what is shown, and an empty dashboard from one section', () => {
    expect(shape(toDraft([section(undefined, 'a', 'b')]))).toEqual(['a b']);
    expect(shape(toDraft([]))).toEqual(['']);
  });

  it('cuts a section that holds more than can be saved', () => {
    const ids = Array.from({ length: 450 }, (_, index) => `d${index}`);
    const draft = toDraft([section('All', ...ids)], 200);
    expect(draft.map(({ title, cards }) => [title, cards.length])).toEqual([
      ['All', 200],
      ['', 200],
      ['', 50],
    ]);
    expect(shape(draft).join(' ').split(' ')).toEqual(ids);
    expect(new Set(draft.map(({ key }) => key)).size).toBe(3);
  });

  it('is sent without keys, blank titles or what is missing, and with the settings of a card', () => {
    const draft = toDraft([
      {
        title: ' Living room ',
        cards: [
          device('a', { missing: 'device' }),
          { type: 'integration', size: 'wide', device: 'a', card: 'dial', config: { turns: 2 }, missing: null },
          { type: 'values', size: 'normal', title: ' ', items: [{ device: 'a', attribute: 'battery', missing: 'device' }] },
        ],
      },
    ]);
    expect(toRequest(draft)).toEqual([
      {
        title: 'Living room',
        cards: [
          { type: 'device', size: 'normal', device: 'a' },
          { type: 'integration', size: 'wide', device: 'a', card: 'dial', config: { turns: 2 } },
          { type: 'values', size: 'normal', items: [{ device: 'a', attribute: 'battery' }] },
        ],
      },
    ]);
  });

  it('moves a card within its section, then on into the next one', () => {
    const draft = toDraft([section('One', 'a', 'b'), section('Two', 'c')]);
    const key = keyOf(draft, 0, 0);
    const once = moveCard(draft, key, 1);
    expect(shape(once)).toEqual(['b a', 'c']);
    const twice = moveCard(once, key, 1);
    expect(shape(twice)).toEqual(['b', 'a c']);
    expect(shape(moveCard(twice, key, 1))).toEqual(['b', 'c a']);
    expect(shape(moveCard(twice, key, -1))).toEqual(['b a', 'c']);
    // What was given is never changed.
    expect(shape(draft)).toEqual(['a b', 'c']);
  });

  it('says where a card cannot go any further', () => {
    const draft = toDraft([section('One', 'a'), section('Two', 'b')]);
    expect(canMoveCard(draft, keyOf(draft, 0, 0), -1)).toBe(false);
    expect(canMoveCard(draft, keyOf(draft, 0, 0), 1)).toBe(true);
    expect(canMoveCard(draft, keyOf(draft, 1, 0), 1)).toBe(false);
    expect(shape(moveCard(draft, keyOf(draft, 1, 0), 1))).toEqual(['a', 'b']);
  });

  it('passes over a full section', () => {
    const full = Array.from({ length: DASHBOARD_LIMITS.cardsPerSection }, (_, index) => `d${index}`);
    const draft = toDraft([section('One', 'a'), section('Full', ...full), section('Three')]);
    expect(hasRoom(draft, draft[1]!)).toBe(false);
    const key = keyOf(draft, 0, 0);
    expect(shape(moveCard(draft, key, 1)).at(2)).toBe('a');
    expect(sendCard(draft, key, draft[1]!.key)).toEqual(draft);
  });

  it('sends a card to another section, adds, changes and removes', () => {
    let draft = toDraft([section('One', 'a', 'b'), section('Two', 'c')]);
    draft = sendCard(draft, keyOf(draft, 0, 0), draft[1]!.key);
    expect(shape(draft)).toEqual(['b', 'c a']);
    draft = addCard(draft, draft[0]!.key, device('new'));
    draft = changeCard(draft, keyOf(draft, 0, 0), device('b', { size: 'wide' }));
    expect(draft[0]!.cards[0]!.card.size).toBe('wide');
    draft = removeCard(draft, keyOf(draft, 1, 0));
    expect(shape(draft)).toEqual(['b new', 'a']);
    draft = moveSection(setSectionTitle(draft, draft[1]!.key, 'Up'), draft[1]!.key, -1);
    expect(draft.map(({ title }) => title)).toEqual(['Up', 'One']);
    expect(shape(removeSection(draft, draft[0]!.key))).toEqual(['b new']);
  });

  it('is unchanged once everything is back in place', () => {
    const draft = toDraft([section('One', 'a', 'b')]);
    const key = keyOf(draft, 0, 0);
    expect(isSameDraft(moveCard(draft, key, 1), draft)).toBe(false);
    expect(isSameDraft(moveCard(moveCard(draft, key, 1), key, -1), draft)).toBe(true);
  });

  it('takes over what the server now says is missing, and keeps the rest', () => {
    const before = toDraft([section('One', 'a', 'b')]);
    const mine = moveCard(before, keyOf(before, 0, 0), 1);
    const after = updateMissing(mine, [{ cards: [device('a', { missing: 'integration' })] }]);
    expect(shape(after)).toEqual(['b a']);
    expect(after[0]!.cards.map(({ card }) => 'missing' in card && card.missing)).toEqual([null, 'integration']);
  });
});

describe('the place of an error', () => {
  const draft = toDraft([section('One', 'a'), section('Two', 'b', 'c')]);

  it.each([
    ['/sections/1/cards/1/items/3/capability', { section: draft[1]!.key, card: keyOf(draft, 1, 1), item: 3 }],
    ['/sections/1/cards/0/device', { section: draft[1]!.key, card: keyOf(draft, 1, 0) }],
    ['/sections/0/title', { section: draft[0]!.key }],
    ['/sections/0/cards', { section: draft[0]!.key }],
    ['/sections/0/cards/9', { section: draft[0]!.key }],
  ])('%s', (path, place) => {
    expect(placeOf(path, draft)).toEqual(place);
  });

  it.each([undefined, '', '/revision', '/sections', '/sections/7/cards/0', '/sections/1x'])('is unknown for %s', (path) => {
    expect(placeOf(path, draft)).toBeUndefined();
  });
});
