import { createHash } from 'node:crypto';
import { ApiError } from '../api/errors.ts';
import { DASHBOARD_LIMITS } from '../api/limits.ts';
import type { DashboardCard as ShownCard, DashboardSection as ShownSection, LayoutRequest } from '../api/types.ts';
import type { DashboardCard, DashboardSection } from '../storage/storage.ts';

/** What a card names: an automation, or a device, and something of it unless the card is the device itself. */
export type Reference =
  | { kind: 'automation'; automation: string }
  | ({ device: string } & ({ kind: 'device' } | { kind: 'capability' | 'attribute' | 'card'; key: string }));

export type Missing = Extract<ShownCard, { type: 'device' }>['missing'];
export type SentSection = NonNullable<LayoutRequest['sections']>[number];

/** The layout nobody composed. */
export function generateSections(deviceIds: readonly string[]): DashboardSection[] {
  return [{ cards: deviceIds.map((device) => ({ type: 'device', size: 'normal', device })) }];
}

/** What identifies a layout: its content, so that nothing has to be counted, stored nor kept in order. */
export function revisionOf(isAutomatic: boolean, sections: readonly ShownSection[]): string {
  return createHash('sha256').update(JSON.stringify([isAutomatic, sections])).digest('base64url').slice(0, 22);
}

/** Tells, for each thing a layout names, what of it is not there. */
export function showSections(
  sections: readonly DashboardSection[],
  missingOf: (reference: Reference) => Missing,
): ShownSection[] {
  return sections.map((section) => ({ ...section, cards: section.cards.map((card) => showCard(card, missingOf)) }));
}

function showCard(card: DashboardCard, missingOf: (reference: Reference) => Missing): ShownCard {
  switch (card.type) {
    case 'controls':
      return { ...card, items: card.items.map((item) => ({ ...item, missing: missingOf(toReference(item)) })) };
    case 'values':
      return { ...card, items: card.items.map((item) => ({ ...item, missing: missingOf(toReference(item)) })) };
    default:
      return { ...card, missing: missingOf(toReference(card)) };
  }
}

/** Every reference of a layout, with its place as a JSON pointer. */
export function* referencesOf(sections: readonly DashboardSection[]): Generator<[Reference, string]> {
  for (const [sectionIndex, { cards }] of sections.entries()) {
    for (const [cardIndex, card] of cards.entries()) {
      const path = `/sections/${sectionIndex}/cards/${cardIndex}`;
      if (card.type !== 'controls' && card.type !== 'values') yield [toReference(card), path];
      else for (const [index, item] of card.items.entries()) yield [toReference(item), `${path}/items/${index}`];
    }
  }
}

function toReference(
  named:
    | { device: string; capability: string }
    | { device: string; attribute: string }
    | { device: string; card?: string }
    | { automation: string },
): Reference {
  if ('automation' in named) return { kind: 'automation', automation: named.automation };
  const { device } = named;
  if ('capability' in named) return { device, kind: 'capability', key: named.capability };
  if ('attribute' in named) return { device, kind: 'attribute', key: named.attribute };
  return 'card' in named && named.card !== undefined ? { device, kind: 'card', key: named.card } : { device, kind: 'device' };
}

/** Ids and keys have no space. */
export function toText(reference: Reference): string {
  if (reference.kind === 'automation') return `automation ${reference.automation}`;
  return reference.kind === 'device' ? reference.device : `${reference.device} ${reference.kind} ${reference.key}`;
}

/** As it is kept: without what the server says of each card. Refuses one that is too big. */
export function acceptSections(sections: readonly SentSection[]): DashboardSection[] {
  const total = sections.reduce((count, { cards }) => count + cards.length, 0);
  if (total > DASHBOARD_LIMITS.cards) {
    throw new ApiError(400, 'too_many_cards', `A dashboard holds at most ${DASHBOARD_LIMITS.cards} cards`);
  }
  return sections.map(({ cards, ...section }, sectionIndex) => ({
    ...section,
    cards: cards.map((card, cardIndex): DashboardCard => {
      if (card.type === 'controls') {
        return { ...card, items: card.items.map(({ device, capability }) => ({ device, capability })) };
      }
      if (card.type === 'values') {
        return { ...card, items: card.items.map(({ device, attribute }) => ({ device, attribute })) };
      }
      if (card.type === 'device') return { type: card.type, size: card.size, device: card.device };
      if (card.type === 'automation') return { type: card.type, size: card.size, automation: card.automation };
      const { type, size, device, card: key, config } = card;
      if (config && Buffer.byteLength(JSON.stringify(config)) > DASHBOARD_LIMITS.configBytes) {
        const path = `/sections/${sectionIndex}/cards/${cardIndex}/config`;
        const message = `The config of a card takes at most ${DASHBOARD_LIMITS.configBytes} bytes: ${path}`;
        throw new ApiError(400, 'config_too_large', message, { path });
      }
      return { type, size, device, card: key, ...(config && { config }) };
    }),
  }));
}
