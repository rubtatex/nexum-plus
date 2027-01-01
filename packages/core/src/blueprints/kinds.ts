import type { Attribute, CapabilityKind } from '@nexumplus/sdk';

export type { CapabilityKind };
export type AttributeKind = Attribute['kind'];

/** Those of the SDK, all of them: the compiler refuses a list that lacks one. */
export const CAPABILITY_KINDS = Object.keys({
  level: 0,
  position: 0,
  toggle: 0,
  choice: 0,
  action: 0,
  number: 0,
  text: 0,
} satisfies Record<CapabilityKind, 0>) as CapabilityKind[];
export const ATTRIBUTE_KINDS = Object.keys({ number: 0, boolean: 0, text: 0, choice: 0 } satisfies Record<AttributeKind, 0>) as AttributeKind[];
