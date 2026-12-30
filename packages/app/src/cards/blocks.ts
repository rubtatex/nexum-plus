import type { DeviceCard } from '@nexumplus/core/api-types';

export type BlockCard = Extract<DeviceCard, { type: 'blocks' }>;
export type CustomCard = Extract<DeviceCard, { type: 'custom' }>;
export type CardBlock = BlockCard['blocks'][number];
export type LeafBlock = Exclude<CardBlock, { type: 'group' }>;

/** What of a card can be shown at the moment. A group goes with the last of its blocks. */
export function visibleBlocks(blocks: readonly CardBlock[], isRelevant: (capability: string) => boolean): CardBlock[] {
  const visible = <Block extends CardBlock>(block: Block): Block[] => {
    if (block.type === 'capabilities') {
      const capabilities = block.capabilities.filter(isRelevant);
      return capabilities.length > 0 ? [{ ...block, capabilities }] : [];
    }
    if (block.type === 'group') {
      const inside = block.blocks.flatMap(visible);
      return inside.length > 0 ? [{ ...block, blocks: inside }] : [];
    }
    return [block];
  };
  return blocks.flatMap(visible);
}
