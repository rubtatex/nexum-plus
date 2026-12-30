import type { Blocker } from '../api/errors.ts';
import type { Automations } from '../automations/automations.ts';
import type { Commands } from '../devices/commands.ts';
import type { Device } from '../devices/device.ts';
import type { DeviceRegistry } from '../devices/registry.ts';
import type { GeneralStop } from '../safety/general-stop.ts';

/** Someone who has just sent something is there, and about to send more. */
const RECENT_MS = 10_000;

/**
 * What must end before the server may restart by its own will. A device is being driven when one of its patterns plays, a value is
 * on its way or rising, a capability is known to be away from its safe value, or something was sent to it in the last 10 seconds; and
 * an automation that runs drives devices whatever it is doing at the moment.
 *
 * After a general stop nothing of this is left, except a lock someone chose to leave closed: a server that stops opens it.
 */
export class Driving {
  readonly #devices: DeviceRegistry;
  readonly #automations: Automations;
  readonly #generalStop: GeneralStop;
  /** By device, on a clock that nobody sets. */
  readonly #drivenAt = new Map<string, number>();

  constructor({ devices, commands, automations, generalStop }: { devices: DeviceRegistry; commands: Commands; automations: Automations; generalStop: GeneralStop }) {
    this.#devices = devices;
    this.#automations = automations;
    this.#generalStop = generalStop;
    commands.onAccepted(({ device }) => this.#drivenAt.set(device, performance.now()));
  }

  list(): Blocker[] {
    const automations = this.#automations.listRunning().map(({ id, name }): Blocker => ({ kind: 'automation', id, name, reasons: [] }));
    const devices = this.#devices.list().flatMap((device): Blocker[] => {
      const reasons = this.#reasonsOf(device);
      return reasons.length > 0 ? [{ kind: 'device', id: device.id, name: device.name, reasons }] : [];
    });
    return [...automations, ...devices];
  }

  #reasonsOf(device: Device): Blocker['reasons'] {
    const { active: isStopped, devices } = this.#generalStop.state;
    if (isStopped) {
      const { outcome, kept = [] } = devices.find(({ id }) => id === device.id) ?? {};
      if (outcome === 'pending') return ['changing'];
      // As they are now: one may have been opened by hand.
      const isKept = device.available && device.listAwayFromSafe(kept.map(({ capability }) => capability)).length > 0;
      return isKept ? ['kept_lock'] : [];
    }
    const keys = device.descriptor.capabilities.map(({ key }) => key);
    const isPlaying = keys.some((key) => device.isPlaying(key));
    const isRecent = performance.now() - (this.#drivenAt.get(device.id) ?? -Infinity) < RECENT_MS;
    return [
      ...(isPlaying ? ['playing' as const] : []),
      ...(!isPlaying && keys.some((key) => device.isUnderWay(key)) ? ['changing' as const] : []),
      ...(!isPlaying && device.mayBeActive ? ['active' as const] : []),
      ...(isRecent ? ['recent_command' as const] : []),
    ];
  }
}
