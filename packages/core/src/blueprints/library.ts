import { readBlueprint, type ReadBlueprint } from '../automations/text.ts';
import type { BlueprintRecord, Storage } from '../storage/storage.ts';

export interface StoredBlueprint extends ReadBlueprint {
  record: BlueprintRecord;
}

/** The blueprints there are, read once. Knows nothing of who uses them. */
export class BlueprintLibrary {
  readonly #entries = new Map<string, StoredBlueprint>();

  constructor(storage: Storage) {
    for (const record of storage.blueprints.list()) this.put(record);
  }

  readonly find = (id: string): StoredBlueprint | undefined => this.#entries.get(id);

  list(): StoredBlueprint[] {
    return [...this.#entries.values()];
  }

  /** Once it is stored. */
  put(record: BlueprintRecord): void {
    this.#entries.set(record.id, { record, ...readBlueprint(record.text) });
  }

  remove(id: string): void {
    this.#entries.delete(id);
  }
}
