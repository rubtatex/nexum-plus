import type { DashboardCard, Device } from '@nexumplus/core/api-types';
import type { CardItem, ItemsCard } from './layout.ts';

export type CardKind = DashboardCard['type'];

/** The devices that have something for that kind of card. */
export function devicesFor(kind: Exclude<CardKind, 'automation'>, devices: readonly Device[]): Device[] {
  switch (kind) {
    case 'device':
      return [...devices];
    case 'controls':
      return devices.filter(({ capabilities }) => capabilities.length > 0);
    case 'values':
      return devices.filter(({ attributes }) => attributes.length > 0);
    case 'integration':
      return devices.filter(({ cards }) => cards.length > 0);
  }
}

/** The kinds that at least one device, or one automation, can fill. */
export function kindsFor(devices: readonly Device[], automations: number): CardKind[] {
  const kinds: CardKind[] = (['device', 'controls', 'values', 'integration'] as const).filter((kind) => devicesFor(kind, devices).length > 0);
  return automations > 0 ? [...kinds, 'automation'] : kinds;
}

/** Everything of a device that a card of chosen items can show. */
export function itemsOf(kind: ItemsCard['type'], { id: device, capabilities, attributes }: Device): CardItem[] {
  return kind === 'controls'
    ? capabilities.map(({ key }) => ({ device, capability: key, missing: null }))
    : attributes.map(({ key }) => ({ device, attribute: key, missing: null }));
}

export interface CardChoice {
  kind: CardKind;
  device: string;
  /** One of the cards of the device. */
  brought: string;
  title: string;
  items: CardItem[];
  automation: string;
}

/** The card that was chosen, or undefined while something is not. `from` is the one being changed. */
export function toCard({ kind, device, brought, title, items, automation }: CardChoice, from?: ItemsCard): DashboardCard | undefined {
  const base = { size: from?.size ?? 'normal', missing: null } as const;
  if (kind === 'device') return device === '' ? undefined : { ...base, type: kind, device };
  if (kind === 'automation') return automation === '' ? undefined : { ...base, type: kind, automation };
  if (kind === 'integration') return device === '' || brought === '' ? undefined : { ...base, type: kind, device, card: brought };
  if (items.length === 0) return undefined;
  const named = { size: base.size, ...(title.trim() !== '' && { title: title.trim() }) };
  return kind === 'controls'
    ? { ...named, type: kind, items: items.filter((item) => 'capability' in item) }
    : { ...named, type: kind, items: items.filter((item) => 'attribute' in item) };
}
