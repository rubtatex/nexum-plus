import type { Attribute, Capability, Device, DeviceCard, IntegrationTranslations } from '@nexumplus/core/api-types';
import type { LeafBlock } from '../cards/blocks.ts';
import type { FormStep } from './config-flow.ts';

/** Says the texts of one integration in the chosen language. What is not translated stays in English. */
export interface Translator {
  text(english: string): string;
  has(english: string): boolean;
}

const PLACEHOLDER = /\{(\w+)\}/g;

interface Template {
  pattern: RegExp;
  names: string[];
  translation: string;
}

/** `Channel {letter}` covers `Channel A`. A text of its own wins over those with something in braces. */
export function createTranslator(texts: IntegrationTranslations[string] = {}): Translator {
  const templates = Object.entries(texts).flatMap(([english, translation]) => toTemplate(english, translation) ?? []);

  function find(english: string): string | undefined {
    if (Object.hasOwn(texts, english)) return texts[english];
    for (const { pattern, names, translation } of templates) {
      const values = pattern.exec(english)?.slice(1);
      if (!values) continue;
      return translation.replace(PLACEHOLDER, (whole, name: string) => values[names.indexOf(name)] ?? whole);
    }
    return undefined;
  }

  return { text: (english) => find(english) ?? english, has: (english) => find(english) !== undefined };
}

function toTemplate(english: string, translation: string): Template | undefined {
  const names = [...english.matchAll(PLACEHOLDER)].map(([, name]) => name!);
  if (names.length === 0) return undefined;
  const literals = english.split(/\{\w+\}/).map((literal) => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return { pattern: new RegExp(`^${literals.join('(.+?)')}$`, 's'), names, translation };
}

/** The name of the device is the user's. */
export function translateDevice(device: Device, translator: Translator): Device {
  return {
    ...device,
    attributes: device.attributes.map((attribute) => translateItem(attribute, translator)),
    capabilities: device.capabilities.map((capability) => ({
      ...translateItem(capability, translator),
      ...(capability.group !== undefined && { group: translator.text(capability.group) }),
    })),
    cards: device.cards.map((card) => translateCard(card, translator)),
  };
}

function translateCard(card: DeviceCard, translator: Translator): DeviceCard {
  const name = translator.text(card.name);
  if (card.type === 'custom') return { ...card, name };
  const blocks = card.blocks.map((block) =>
    block.type === 'group'
      ? {
          ...block,
          ...(block.title !== undefined && { title: translator.text(block.title) }),
          blocks: block.blocks.map((leaf) => translateLeaf(leaf, translator)),
        }
      : translateLeaf(block, translator),
  );
  return { ...card, name, blocks };
}

function translateLeaf(block: LeafBlock, translator: Translator): LeafBlock {
  return block.type === 'heading' || block.type === 'text' ? { ...block, text: translator.text(block.text) } : block;
}

function translateItem<Item extends Attribute | Capability>(item: Item, translator: Translator): Item {
  return {
    ...item,
    name: translator.text(item.name),
    ...(item.kind === 'choice' && { options: translateOptions(item.options, translator) }),
  };
}

/** Everything but the errors, which the interface may word itself. */
export function translateForm(form: FormStep, translator: Translator): FormStep {
  return {
    ...form,
    title: translator.text(form.title),
    ...(form.description !== undefined && { description: translator.text(form.description) }),
    fields: form.fields.map((field) => ({
      ...field,
      label: translator.text(field.label),
      ...(field.description !== undefined && { description: translator.text(field.description) }),
      ...(field.type === 'choice' && { options: translateOptions(field.options, translator) }),
    })),
  };
}

function translateOptions<Option extends { label: string }>(options: Option[], translator: Translator): Option[] {
  return options.map((option) => ({ ...option, label: translator.text(option.label) }));
}
