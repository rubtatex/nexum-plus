import type { Toy } from './toy.ts';

/** What is kept of a toy to recognise it. The protocol never gives an address nor a serial number. */
export interface KnownToy {
  /** Name of the model. */
  name: string;
  /** Tells apart toys of the same model: 1, 2… */
  number: number;
  /** The last one the server gave it. */
  index: number;
  /** The last name it had in Intiface. */
  label: string | null;
}

/**
 * Finds which known toys these are, and numbers the others. In order: the same model with the name someone
 * gave it in Intiface, the same model with the same index, then the same model that did not come back yet
 * since the connection, because an Intiface that restarts may count again from 0. Two toys of one model
 * without such a name can therefore be taken for each other after a restart.
 */
export function recognise(
  toys: readonly Toy[],
  known: readonly KnownToy[],
  { isPresent, wasSeen }: { isPresent: (toy: KnownToy) => boolean; wasSeen: (toy: KnownToy) => boolean },
): Map<Toy, KnownToy> {
  const found = new Map<Toy, KnownToy>();
  const all = [...known];
  const rules: ((toy: Toy, candidate: KnownToy) => boolean)[] = [
    ({ label }, candidate) => label !== undefined && label === candidate.label,
    ({ index }, candidate) => index === candidate.index,
    (_toy, candidate) => !wasSeen(candidate),
  ];
  for (const isSame of rules) {
    for (const toy of toys) {
      if (found.has(toy)) continue;
      const match = all.find(
        (candidate) =>
          candidate.name === toy.name &&
          !isPresent(candidate) &&
          ![...found.values()].includes(candidate) &&
          // Two different names given by someone are two different toys.
          (toy.label === undefined || candidate.label === null || toy.label === candidate.label) &&
          isSame(toy, candidate),
      );
      if (match) found.set(toy, match);
    }
  }
  for (const toy of toys) {
    if (found.has(toy)) continue;
    const numbers = all.filter(({ name }) => name === toy.name).map(({ number }) => number);
    const added = { name: toy.name, number: Math.max(0, ...numbers) + 1, index: toy.index, label: toy.label ?? null };
    all.push(added);
    found.set(toy, added);
  }
  return found;
}
