/**
 * Cards that an integration brings for one of its devices, besides the plain device card. They are chosen when
 * someone composes a dashboard. A card arranges what the device already has: it adds nothing that can be driven.
 */
export type DeviceCard = BlockCard | CustomCard;

/** Made of blocks, which the interface draws with its own controls. Prefer it: it follows every change of theme. */
export interface BlockCard {
  type: 'blocks';
  /** Lower case letters, digits and underscores; unique among the cards of the device. Dashboards refer to it. */
  key: string;
  name: string;
  /** 32 at most. */
  blocks: CardBlock[];
}

/** Drawn by JavaScript of the integration: see `@nexumplus/sdk/card`. */
export interface CustomCard {
  type: 'custom';
  /** That of a card declared in `cards` of the manifest, which has its name. */
  key: string;
}

/** Texts are in English, translated like all others. Keys are those of the same description. */
export type CardBlock = GroupBlock | LeafBlock;

/** Sets blocks apart, under a title if there is one. Groups do not nest. */
export interface GroupBlock {
  type: 'group';
  title?: string;
  /** 32 at most. */
  blocks: LeafBlock[];
}

export type LeafBlock =
  | {
      type: 'capabilities';
      /** `column` when absent. A `row` goes to the next line where there is no room. */
      layout?: 'column' | 'row';
      capabilities: string[];
    }
  /** Name and value of each, as in the device card. */
  | { type: 'attributes'; attributes: string[] }
  | { type: 'heading'; text: string }
  | { type: 'text'; text: string };
