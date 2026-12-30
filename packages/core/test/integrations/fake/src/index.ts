import type { Integration } from '@nexumplus/sdk';

/** Behaves as the running test decides, through a global: the server imports this file by itself. */
const behaviour = () => (globalThis as unknown as { fake: Integration }).fake;

export default {
  createFlow: (context) => behaviour().createFlow(context),
  parseEntry: (data) => behaviour().parseEntry(data),
  setup: (entry) => behaviour().setup(entry),
} satisfies Integration;
