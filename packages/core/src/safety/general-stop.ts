import type { Capability, CapabilityValue } from '@nexumplus/sdk';
import type { FastifyBaseLogger } from 'fastify';
import type { Auth } from '../access/accounts.ts';
import type { Permission } from '../access/permissions.ts';
import { ApiError } from '../api/errors.ts';
import type { Device, StopOutcome } from '../devices/device.ts';
import type { DeviceRegistry } from '../devices/registry.ts';
import type { StateStore, TopicWriter } from '../state/state-store.ts';
import type { SettingRepository } from '../storage/storage.ts';

export const SAFETY_TOPIC = 'safety';
/** Where it is kept among the settings. */
export const GENERAL_STOP_SETTING = 'general-stop';

export type DeviceStopState = StopOutcome | 'pending';

/** A lock left as it was because someone chose so, with what it has; null when nobody knows. */
export interface KeptCapability {
  capability: string;
  value: CapabilityValue;
}

interface StopRecord {
  stoppedAt: number;
  by: { id: string; name: string; tokenId: string | null };
  devices: Record<string, DeviceStopState>;
  /** By device. Absent from what older versions saved. */
  kept?: Record<string, KeptCapability[]>;
}

export interface SafetyState {
  active: boolean;
  stoppedAt: string | null;
  stoppedBy: { id: string; name: string } | null;
  devices: { id: string; outcome: DeviceStopState; kept: KeptCapability[] }[];
}

export interface StopEvent {
  at: number;
  action: 'stopped' | 'released';
  userId: string;
  tokenId: string | null;
}

export interface GeneralStopOptions {
  devices: DeviceRegistry;
  settings: SettingRepository;
  state: StateStore;
  log: FastifyBaseLogger;
}

/**
 * Stops everything and keeps it stopped, a restart of the server included, until someone releases it.
 * Nothing here may depend on an integration behaving well, nor on the disk accepting a write.
 */
export class GeneralStop {
  readonly #devices: DeviceRegistry;
  readonly #settings: SettingRepository;
  readonly #log: FastifyBaseLogger;
  readonly #topic: TopicWriter;
  readonly #listeners = new Set<(event: StopEvent) => void>();
  #stop: StopRecord | undefined;
  #isShuttingDown = false;
  /** How many devices are being stopped. */
  #stopping = 0;

  constructor({ devices, settings, state, log }: GeneralStopOptions) {
    this.#devices = devices;
    this.#settings = settings;
    this.#log = log;
    this.#topic = state.define({ name: SAFETY_TOPIC, permission: 'safety.stop' });
    this.#stop = (settings.get(GENERAL_STOP_SETTING) as StopRecord | null | undefined) ?? undefined;
    for (const [id, outcome] of Object.entries(this.#stop?.devices ?? {})) {
      // The server went down before knowing.
      if (outcome === 'pending') this.#stop!.devices[id] = 'not_sent';
    }
    this.#publish();

    devices.onReachable((device) => {
      // It may still be doing what it was doing when the link was lost.
      if (this.#stop && !this.#isShuttingDown) void this.#stopDevice(this.#stop, device).then(() => this.#save());
      else device.makeUnknownSafe();
    });
  }

  get state(): SafetyState {
    const stop = this.#stop;
    return {
      active: stop !== undefined,
      stoppedAt: stop ? new Date(stop.stoppedAt).toISOString() : null,
      stoppedBy: stop ? { id: stop.by.id, name: stop.by.name } : null,
      devices: Object.entries(stop?.devices ?? {}).map(([id, outcome]) => ({
        id,
        outcome,
        kept: stop?.kept?.[id] ?? [],
      })),
    };
  }

  onChange(listener: (event: StopEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Throws while no command may be sent, unless it opens a lock this stop left closed. */
  requireRunning(command?: { device: Device; capability: Capability; value: CapabilityValue }): void {
    if (this.#isShuttingDown) throw new ApiError(503, 'server_stopping', 'The server is stopping');
    if (this.#stop && command) {
      const { device, capability, value } = command;
      const isKept = this.#stop.kept?.[device.id]?.some((kept) => kept.capability === capability.key);
      if (isKept && capability.safeValue !== null && value === capability.safeValue) return;
    }
    if (this.#stop) throw new ApiError(409, 'general_stop_active', 'Everything is stopped: release the stop first');
  }

  /**
   * Resolves once every device answered or had its time. Stopping again while stopped sends everything
   * once more, which is what someone pressing twice wants. No restriction of an account or a token applies.
   */
  async stop(auth: Auth): Promise<SafetyState> {
    requirePermission(auth, 'safety.stop');
    const stop = (this.#stop ??= {
      stoppedAt: Date.now(),
      by: { id: auth.user.id, name: auth.user.displayName, tokenId: tokenOf(auth) },
      devices: {},
    });
    const stopping = this.#devices.list().map((device) => this.#stopDevice(stop, device));
    // Only now: neither the disk nor a listener may delay what is being sent.
    this.#publish();
    this.#save();
    this.#notify('stopped', auth);
    await Promise.all(stopping);
    this.#save();
    return this.state;
  }

  /** Lets commands through again. No value comes back by itself. */
  release(auth: Auth): SafetyState {
    requirePermission(auth, 'safety.release');
    // A safe value still on its way would undo the first command sent afterwards.
    if (this.#stopping > 0) {
      throw new ApiError(409, 'stop_in_progress', 'Devices are still being stopped');
    }
    if (this.#stop) {
      for (const id of Object.keys(this.#stop.devices)) {
        this.#topic.delete(`device.${id}`);
        this.#recordKept(this.#stop, id, []);
      }
      this.#stop = undefined;
      this.#save();
      this.#publish();
      this.#notify('released', auth);
    }
    return this.state;
  }

  /** Call after a command: a lock opened meanwhile is no longer one that was left closed. */
  refreshKept(device: Device): void {
    const stop = this.#stop;
    const kept = stop?.kept?.[device.id] ?? [];
    if (!stop || kept.length === 0) return;
    this.#recordKept(stop, device.id, device.listAwayFromSafe(kept.map(({ capability }) => capability)));
    this.#save();
  }

  /** From now on commands are refused, before anything else: nothing starts once the server has decided to restart. */
  refuseCommands(): void {
    this.#isShuttingDown = true;
  }

  /** Makes everything safe before the server goes away. Commands are refused from now on. */
  async shutDown(): Promise<void> {
    this.#isShuttingDown = true;
    const error = new ApiError(503, 'server_stopping', 'The server is stopping');
    await Promise.all(this.#devices.list().map((device) => device.stop(error)));
  }

  async #stopDevice(stop: StopRecord, device: Device): Promise<void> {
    this.#stopping += 1;
    this.#record(stop, device.id, 'pending');
    const keep = device.keptAtStop;
    let outcome: StopOutcome = 'not_sent';
    try {
      outcome = await device.stop(new ApiError(409, 'general_stop_active', 'Everything was stopped'), keep);
    } catch (error) {
      this.#log.error({ err: error, device: device.id }, 'could not stop');
    }
    this.#stopping -= 1;
    this.#recordKept(stop, device.id, device.listAwayFromSafe(keep));
    this.#record(stop, device.id, outcome);
  }

  #record(stop: StopRecord, deviceId: string, outcome: DeviceStopState): void {
    stop.devices[deviceId] = outcome;
    if (this.#stop === stop) this.#topic.set(`device.${deviceId}`, outcome);
  }

  #recordKept(stop: StopRecord, deviceId: string, kept: KeptCapability[]): void {
    const previous = stop.kept?.[deviceId] ?? [];
    stop.kept = { ...stop.kept, [deviceId]: kept };
    if (this.#stop !== stop) return;
    for (const { capability } of previous) this.#topic.delete(`kept.${deviceId}.${capability}`);
    for (const { capability, value } of kept) this.#topic.set(`kept.${deviceId}.${capability}`, value);
  }

  #publish(): void {
    const { active, stoppedAt, stoppedBy } = this.state;
    this.#topic.update({
      active,
      stoppedAt,
      stoppedById: stoppedBy?.id ?? null,
      stoppedByName: stoppedBy?.name ?? null,
      ...Object.fromEntries(this.state.devices.map(({ id, outcome }) => [`device.${id}`, outcome])),
      ...Object.fromEntries(
        this.state.devices.flatMap(({ id, kept }) =>
          kept.map(({ capability, value }) => [`kept.${id}.${capability}`, value]),
        ),
      ),
    });
  }

  #save(): void {
    try {
      this.#settings.set(GENERAL_STOP_SETTING, this.#stop ?? null);
    } catch (error) {
      this.#log.error({ err: error }, 'the state of the general stop could not be saved');
    }
  }

  #notify(action: StopEvent['action'], auth: Auth): void {
    for (const listener of this.#listeners) {
      try {
        listener({ at: Date.now(), action, userId: auth.user.id, tokenId: tokenOf(auth) });
      } catch (error) {
        this.#log.error({ err: error }, 'general stop listener failed');
      }
    }
  }
}

function requirePermission(auth: Auth, permission: Permission): void {
  if (!auth.permissions.has(permission)) throw new ApiError(403, 'forbidden', `Needs the permission ${permission}`);
}

function tokenOf({ credential }: Auth): string | null {
  return credential.kind === 'token' ? credential.id : null;
}
