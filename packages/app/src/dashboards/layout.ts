import { DASHBOARD_LIMITS } from '@nexumplus/core/api-limits';
import type { DashboardCard, DashboardSection, LayoutRequest } from '@nexumplus/core/api-types';

export type ItemsCard = Extract<DashboardCard, { type: 'controls' | 'values' }>;
export type CardItem = ItemsCard['items'][number];
export type Missing = CardItem['missing'];

/** A card or a section being shown, with what tells it from the others while they move. */
export interface KeyedCard {
  key: string;
  card: DashboardCard;
}
export interface KeyedSection {
  key: string;
  title: string;
  cards: KeyedCard[];
}

/** What an item names on its device. */
export const partOf = (item: CardItem): string => ('capability' in item ? item.capability : item.attribute);

export const hasItems = (card: DashboardCard): card is ItemsCard => card.type === 'controls' || card.type === 'values';

/** What a card shows, whatever its size, its title and what is missing. */
function contentOf(card: DashboardCard): string {
  if (hasItems(card)) return `${card.type} ${card.items.map((item) => `${item.device}.${partOf(item)}`).join(' ')}`;
  if (card.type === 'automation') return `automation ${card.automation}`;
  return card.type === 'device' ? `device ${card.device}` : `integration ${card.device}.${card.card}`;
}

/** Keys come from the content, so that a card that did not change stays in place when the layout is read again. */
export function withKeys(sections: readonly DashboardSection[]): KeyedSection[] {
  return sections.map(({ title = '', cards }, index) => {
    const seen = new Map<string, number>();
    return {
      key: `section ${index}`,
      title,
      cards: cards.map((card) => {
        const content = contentOf(card);
        const count = (seen.get(content) ?? 0) + 1;
        seen.set(content, count);
        return { key: `${index} ${content} ${count}`, card };
      }),
    };
  });
}

/** What can be shown to whoever only looks. A section goes with the last of its cards. */
export function presentSections(
  sections: readonly KeyedSection[],
  isPresent: (device: string) => boolean,
): KeyedSection[] {
  const isThere = ({ device, missing }: { device: string; missing: Missing }) => missing === null && isPresent(device);
  return sections.flatMap((section) => {
    const cards = section.cards.flatMap(({ key, card }): KeyedCard[] => {
      if (card.type === 'controls') {
        const items = card.items.filter(isThere);
        return items.length > 0 ? [{ key, card: { ...card, items } }] : [];
      }
      if (card.type === 'values') {
        const items = card.items.filter(isThere);
        return items.length > 0 ? [{ key, card: { ...card, items } }] : [];
      }
      if (card.type === 'automation') return card.missing === null ? [{ key, card }] : [];
      return isThere(card) ? [{ key, card }] : [];
    });
    return cards.length > 0 ? [{ ...section, cards }] : [];
  });
}

/** The devices of a layout, each once. */
export function devicesOf(sections: readonly KeyedSection[]): string[] {
  const cards = sections.flatMap((section) => section.cards.map(({ card }) => card));
  return [...new Set(cards.flatMap((card) => {
    if (card.type === 'automation') return [];
    return hasItems(card) ? card.items.map(({ device }) => device) : [card.device];
  }))];
}

export interface ItemRun {
  device: string;
  items: CardItem[];
}

/** Items that follow one another on the same device, which is then named once. The order chosen is kept. */
export function toRuns(items: readonly CardItem[]): ItemRun[] {
  const runs: ItemRun[] = [];
  for (const item of items) {
    const last = runs.at(-1);
    if (last?.device === item.device) last.items.push(item);
    else runs.push({ device: item.device, items: [item] });
  }
  return runs;
}

// --- Editing. Nothing is changed in place: each function returns the new sections.

let created = 0;
const newKey = () => `new ${(created += 1)}`;

/** What editing starts from. Sections beyond what the server accepts are cut; an empty dashboard gets one. */
export function toDraft(sections: readonly DashboardSection[], perSection: number = DASHBOARD_LIMITS.cardsPerSection): KeyedSection[] {
  const draft = withKeys(sections).flatMap((section) => {
    const parts = [{ ...section, cards: section.cards.slice(0, perSection) }];
    for (let from = perSection; from < section.cards.length; from += perSection) {
      parts.push({ key: newKey(), title: '', cards: section.cards.slice(from, from + perSection) });
    }
    return parts;
  });
  return draft.length > 0 ? draft : [newSection()];
}

type SentSections = NonNullable<LayoutRequest['sections']>;

/** As it is sent: without keys, nor what the server says is missing, nor empty titles. */
export function toRequest(draft: readonly KeyedSection[]): SentSections {
  return draft.map(({ title, cards }) => ({ ...titled(title), cards: cards.map(({ card }) => toSentCard(card)) }));
}

const titled = (title: string | undefined) => (title?.trim() ? { title: title.trim() } : {});

function toSentCard(card: DashboardCard): SentSections[number]['cards'][number] {
  switch (card.type) {
    case 'controls':
      return {
        type: card.type,
        size: card.size,
        ...titled(card.title),
        items: card.items.map(({ device, capability }) => ({ device, capability })),
      };
    case 'values':
      return {
        type: card.type,
        size: card.size,
        ...titled(card.title),
        items: card.items.map(({ device, attribute }) => ({ device, attribute })),
      };
    case 'automation':
      return { type: card.type, size: card.size, automation: card.automation };
    case 'device':
      return { type: card.type, size: card.size, device: card.device };
    case 'integration':
      return { type: card.type, size: card.size, device: card.device, card: card.card, ...(card.config && { config: card.config }) };
  }
}

/** Whether two layouts are the same but for what is missing at the moment. */
export function isSameLayout(a: readonly DashboardSection[], b: readonly DashboardSection[]): boolean {
  return toText(withKeys(a)) === toText(withKeys(b));
}
export const isSameDraft = (a: readonly KeyedSection[], b: readonly KeyedSection[]): boolean => toText(a) === toText(b);
const toText = (sections: readonly KeyedSection[]) => JSON.stringify(toRequest(sections));

export const newSection = (): KeyedSection => ({ key: newKey(), title: '', cards: [] });

export const countCards = (draft: readonly KeyedSection[]): number =>
  draft.reduce((count, { cards }) => count + cards.length, 0);

/** Whether one more card fits. */
export const hasRoom = (draft: readonly KeyedSection[], { cards }: KeyedSection): boolean =>
  cards.length < DASHBOARD_LIMITS.cardsPerSection && countCards(draft) < DASHBOARD_LIMITS.cards;

const mapSection = (draft: readonly KeyedSection[], key: string, change: (section: KeyedSection) => KeyedSection) =>
  draft.map((section) => (section.key === key ? change(section) : section));

export const setSectionTitle = (draft: readonly KeyedSection[], key: string, title: string): KeyedSection[] =>
  mapSection(draft, key, (section) => ({ ...section, title }));

export const removeSection = (draft: readonly KeyedSection[], key: string): KeyedSection[] =>
  draft.filter((section) => section.key !== key);

/** Exchanges two neighbours. Unchanged at the ends. */
export function swap<Item>(items: readonly Item[], index: number, by: -1 | 1): Item[] {
  const result = [...items];
  const [item, other] = [items[index], items[index + by]];
  if (item !== undefined && other !== undefined) [result[index], result[index + by]] = [other, item];
  return result;
}

export const moveSection = (draft: readonly KeyedSection[], key: string, by: -1 | 1): KeyedSection[] =>
  swap(draft, draft.findIndex((section) => section.key === key), by);

export const addCard = (draft: readonly KeyedSection[], section: string, card: DashboardCard): KeyedSection[] =>
  mapSection(draft, section, (into) => ({ ...into, cards: [...into.cards, { key: newKey(), card }] }));

export const removeCard = (draft: readonly KeyedSection[], key: string): KeyedSection[] =>
  draft.map((section) => ({ ...section, cards: section.cards.filter((card) => card.key !== key) }));

export const changeCard = (draft: readonly KeyedSection[], key: string, card: DashboardCard): KeyedSection[] =>
  draft.map((section) => ({
    ...section,
    cards: section.cards.map((other) => (other.key === key ? { key, card } : other)),
  }));

function find(draft: readonly KeyedSection[], key: string): { section: number; index: number; card: KeyedCard } | undefined {
  for (const [section, { cards }] of draft.entries()) {
    const index = cards.findIndex((card) => card.key === key);
    if (index !== -1) return { section, index, card: cards[index]! };
  }
  return undefined;
}

/** To the end of a section, or to its start. Refused when that section is full. */
export function sendCard(draft: readonly KeyedSection[], key: string, section: string, at: 'start' | 'end' = 'end'): KeyedSection[] {
  const found = find(draft, key);
  const target = draft.find((other) => other.key === section);
  if (!found || !target || draft[found.section] === target) return [...draft];
  if (target.cards.length >= DASHBOARD_LIMITS.cardsPerSection) return [...draft];
  return mapSection(removeCard(draft, key), section, (into) => ({
    ...into,
    cards: at === 'end' ? [...into.cards, found.card] : [found.card, ...into.cards],
  }));
}

/** One place up or down. Past the end of its section, a card goes on into the next one that has room. */
export function moveCard(draft: readonly KeyedSection[], key: string, by: -1 | 1): KeyedSection[] {
  const found = find(draft, key);
  if (!found) return [...draft];
  const { cards } = draft[found.section]!;
  if (cards[found.index + by]) {
    return mapSection(draft, draft[found.section]!.key, (section) => ({ ...section, cards: swap(cards, found.index, by) }));
  }
  const beyond = by === 1 ? draft.slice(found.section + 1) : draft.slice(0, found.section).reverse();
  const next = beyond.find((section) => section.cards.length < DASHBOARD_LIMITS.cardsPerSection);
  return next ? sendCard(draft, key, next.key, by === 1 ? 'start' : 'end') : [...draft];
}

export function canMoveCard(draft: readonly KeyedSection[], key: string, by: -1 | 1): boolean {
  const found = find(draft, key);
  if (!found) return false;
  const beyond = by === 1 ? draft.slice(found.section + 1) : draft.slice(0, found.section);
  return (
    draft[found.section]!.cards[found.index + by] !== undefined ||
    beyond.some(({ cards }) => cards.length < DASHBOARD_LIMITS.cardsPerSection)
  );
}

/** What the server now says is missing, for a draft whose layout did not change otherwise. */
export function updateMissing(draft: readonly KeyedSection[], sections: readonly DashboardSection[]): KeyedSection[] {
  const known = new Map<string, Missing>();
  const nameOf = (kind: string, { device }: { device: string }, part = '') => `${kind} ${device} ${part}`;
  for (const card of sections.flatMap(({ cards }) => cards)) {
    if (hasItems(card)) for (const item of card.items) known.set(nameOf(card.type, item, partOf(item)), item.missing);
    else if (card.type === 'automation') known.set(`automation ${card.automation}`, card.missing);
    else known.set(nameOf(card.type, card, card.type === 'integration' ? card.card : ''), card.missing);
  }
  const missingOf = (name: string, before: Missing) => (known.has(name) ? known.get(name)! : before);
  const update = (card: DashboardCard): DashboardCard => {
    switch (card.type) {
      case 'controls':
        return { ...card, items: card.items.map((item) => ({ ...item, missing: missingOf(nameOf(card.type, item, item.capability), item.missing) })) };
      case 'values':
        return { ...card, items: card.items.map((item) => ({ ...item, missing: missingOf(nameOf(card.type, item, item.attribute), item.missing) })) };
      case 'integration':
        return { ...card, missing: missingOf(nameOf(card.type, card, card.card), card.missing) };
      case 'automation':
        return { ...card, missing: missingOf(`automation ${card.automation}`, card.missing) };
      case 'device':
        return { ...card, missing: missingOf(nameOf(card.type, card), card.missing) };
    }
  };
  return draft.map((section) => ({ ...section, cards: section.cards.map(({ key, card }) => ({ key, card: update(card) })) }));
}

/** The part of a draft that an error of the server is about. */
export interface ErrorPlace {
  section: string;
  card?: string;
  /** Of an item of the card. */
  item?: number;
}

/** Reads a JSON pointer into what was sent. Undefined when it names no part of it. */
export function placeOf(path: string | undefined, draft: readonly KeyedSection[]): ErrorPlace | undefined {
  const match = /^\/sections\/(\d+)(?:\/cards\/(\d+)(?:\/items\/(\d+))?)?(?:\/|$)/.exec(path ?? '');
  const section = match && draft[Number(match[1])];
  if (!section) return undefined;
  const card = match[2] === undefined ? undefined : section.cards[Number(match[2])];
  if (!card) return { section: section.key };
  return { section: section.key, card: card.key, ...(match[3] !== undefined && { item: Number(match[3]) }) };
}
