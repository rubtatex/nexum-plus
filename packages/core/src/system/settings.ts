import type { SettingRepository } from '../storage/storage.ts';

const NAME = 'installation-name';
const SETUP = 'setup';

export interface ServerSettings {
  /** Name of this installation. */
  name: string;
}

export const SETUP_STEPS = ['settings', 'integrations'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];
export type SetupStepState = 'pending' | 'done' | 'skipped';
export type SetupSteps = Record<SetupStep, SetupStepState>;

/** Settings of the installation, and how far its guided setup went. */
export class Settings {
  readonly #repository: SettingRepository;

  constructor(repository: SettingRepository) {
    this.#repository = repository;
  }

  read(): ServerSettings {
    const name = this.#repository.get(NAME);
    return { name: typeof name === 'string' ? name : 'Nexum+' };
  }

  update({ name }: { name?: string | undefined }): ServerSettings {
    if (name !== undefined) this.#repository.set(NAME, name.trim());
    return this.read();
  }

  /** The steps that follow the creation of the administrator. */
  readSetup(): SetupSteps {
    const stored = this.#repository.get(SETUP) as Partial<SetupSteps> | undefined;
    return { settings: stored?.settings ?? 'pending', integrations: stored?.integrations ?? 'pending' };
  }

  updateSetup(changes: { [step in SetupStep]?: SetupStepState | undefined }): SetupSteps {
    const { settings, integrations } = this.readSetup();
    this.#repository.set(SETUP, {
      settings: changes.settings ?? settings,
      integrations: changes.integrations ?? integrations,
    });
    return this.readSetup();
  }
}
