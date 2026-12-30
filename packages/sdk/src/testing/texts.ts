import type { CommandRefusal, DeviceDescriptor } from '../device.ts';
import type { FlowResult } from '../flow.ts';
import type { IntegrationManifest } from '../manifest.ts';

/** Every text of these that a user reads, except names that are kept as data. For tests of translations. */
export function textsOf(...sources: (IntegrationManifest | DeviceDescriptor | FlowResult | CommandRefusal)[]): string[] {
  const texts = new Set<string | undefined>();
  for (const source of sources) {
    if (source instanceof Error) {
      texts.add(source.message);
    } else if ('apiVersion' in source) {
      texts.add(source.name).add(source.description);
      for (const card of source.cards ?? []) texts.add(card.name);
    } else if (!('type' in source)) {
      for (const attribute of source.attributes ?? []) {
        texts.add(attribute.name);
        if (attribute.kind === 'choice') for (const { label } of attribute.options) texts.add(label);
      }
      for (const capability of source.capabilities ?? []) {
        texts.add(capability.name).add(capability.group);
        if (capability.kind === 'choice') for (const { label } of capability.options) texts.add(label);
      }
      for (const card of source.cards ?? []) {
        if (card.type !== 'blocks') continue;
        texts.add(card.name);
        for (const block of card.blocks.flatMap((block) => (block.type === 'group' ? [block, ...block.blocks] : [block]))) {
          if (block.type === 'group') texts.add(block.title);
          else if ('text' in block) texts.add(block.text);
        }
      }
    } else if (source.type === 'form') {
      texts.add(source.title).add(source.description);
      for (const field of source.fields) {
        texts.add(field.label).add(field.description);
        if (field.type === 'choice') for (const { label } of field.options) texts.add(label);
      }
      for (const { message } of source.errors ?? []) texts.add(message);
    } else if (source.type === 'abort') {
      texts.add(source.message);
    }
  }
  texts.delete(undefined);
  // Numbers and units read the same everywhere.
  return [...(texts as Set<string>)].filter((text) => /\p{L}{2}/u.test(text));
}
