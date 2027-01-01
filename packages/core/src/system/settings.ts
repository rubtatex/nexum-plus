import type { SettingRepository } from '../storage/storage.ts';

const NAME = 'installation-name';
const SETUP = 'setup';
const MCP = 'mcp-server';
const NETWORK_NAME = 'network-name';
const DEFAULT_NETWORK_NAME = 'nexum';

export interface ServerSettings {
  /** Name of this installation. */
  name: string;
}

export interface McpSettings {
  /** Whether assistants can connect. */
  enabled: boolean;
}

export interface NetworkNameSettings {
  /** Whether the server answers for a name on the local network. */
  enabled: boolean;
  /** The one wanted, without `.local`. */
  name: string;
  /** The one it had last, such as `nexum-2` when another machine has the one wanted. */
  held: string | null;
}

export const SETUP_STEPS = ['sound', 'settings', 'integrations'] as const;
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

  /** Off until someone turns it on. */
  readMcp(): McpSettings {
    return { enabled: this.#repository.get(MCP) === true };
  }

  updateMcp({ enabled }: McpSettings): McpSettings {
    this.#repository.set(MCP, enabled);
    return this.readMcp();
  }

  readNetworkName(): NetworkNameSettings {
    const stored = this.#repository.get(NETWORK_NAME) as Partial<NetworkNameSettings> | undefined;
    return { enabled: stored?.enabled ?? true, name: stored?.name ?? DEFAULT_NETWORK_NAME, held: stored?.held ?? null };
  }

  updateNetworkName(changes: { enabled?: boolean | undefined; name?: string | undefined }): NetworkNameSettings {
    const { enabled, name, held } = this.readNetworkName();
    const wanted = changes.name ?? name;
    this.#repository.set(NETWORK_NAME, { enabled: changes.enabled ?? enabled, name: wanted, held: wanted === name ? held : null });
    return this.readNetworkName();
  }

  rememberNetworkName(held: string): void {
    const settings = this.readNetworkName();
    if (settings.held !== held) this.#repository.set(NETWORK_NAME, { ...settings, held });
  }

  /** The steps that follow the creation of the administrator. */
  readSetup(): SetupSteps {
    const stored = this.#repository.get(SETUP) as Partial<SetupSteps> | undefined;
    return {
      // An installation whose setup had started before this step existed is not asked again.
      sound: stored?.sound ?? (stored ? 'skipped' : 'pending'),
      settings: stored?.settings ?? 'pending',
      integrations: stored?.integrations ?? 'pending',
    };
  }

  updateSetup(changes: { [step in SetupStep]?: SetupStepState | undefined }): SetupSteps {
    const { sound, settings, integrations } = this.readSetup();
    this.#repository.set(SETUP, {
      sound: changes.sound ?? sound,
      settings: changes.settings ?? settings,
      integrations: changes.integrations ?? integrations,
    });
    return this.readSetup();
  }
}
