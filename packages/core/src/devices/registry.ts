import type { Capability, DeviceDriver, DeviceInfo } from '@nexumplus/sdk';
import type { FastifyBaseLogger } from 'fastify';
import { ApiError } from '../api/errors.ts';
import type { IntegrationCards } from '../integrations/cards.ts';
import type { StateStore, TopicWriter } from '../state/state-store.ts';
import type { AdjustmentRecord, DeviceRecord, EntryRecord, LimitRecord, Storage } from '../storage/storage.ts';
import { adjustCapability, needsDriverPlay, needsDriverStop, parseDescriptor, type CompleteDescriptor } from './descriptor.ts';
import { Device, type DeviceOptions, type DeviceTimeouts } from './device.ts';
import { firstFreeId, toDeviceId } from './ids.ts';
import { ceilingFloor, isNumeric, requireValue } from './values.ts';

export const DEVICES_TOPIC = 'devices';
export const deviceTopic = (id: string) => `device/${id}`;

export interface RegistryOptions {
  storage: Storage;
  state: StateStore;
  log: FastifyBaseLogger;
  cards: IntegrationCards;
  timeouts?: DeviceTimeouts | undefined;
}

/** The devices of enabled integrations. Those of a disabled one stay in storage only. */
export class DeviceRegistry {
  readonly #storage: Storage;
  readonly #state: StateStore;
  readonly #log: FastifyBaseLogger;
  readonly #cards: IntegrationCards;
  readonly #timeouts: DeviceTimeouts | undefined;
  readonly #summary: TopicWriter;
  readonly #devices = new Map<string, Device>();
  readonly #reachableListeners = new Set<(device: Device) => void>();
  readonly #changeListeners = new Set<() => void>();
  readonly #lossListeners = new Set<(device: Device) => void>();
  readonly #reached = new Set<Device>();
  #readingListener: NonNullable<DeviceOptions['onReading']> | undefined;
  readonly #redescribeListeners = new Set<(device: Device) => () => void>();

  constructor({ storage, state, log, cards, timeouts }: RegistryOptions) {
    this.#storage = storage;
    this.#state = state;
    this.#log = log;
    this.#cards = cards;
    this.#timeouts = timeouts;
    this.#summary = state.define({ name: DEVICES_TOPIC, permission: 'devices.view' });
  }

  list(): Device[] {
    return [...this.#devices.values()];
  }

  listForEntry(entryId: string): Device[] {
    return this.list().filter((device) => device.entryId === entryId);
  }

  find(id: string): Device | undefined {
    return this.#devices.get(id);
  }

  get(id: string): Device {
    const device = this.find(id);
    if (!device) throw new ApiError(404, 'unknown_device', 'No such device');
    return device;
  }

  /** Called each time a device can be reached again, before anything is sent to it. */
  onReachable(listener: (device: Device) => void): void {
    this.#reachableListeners.add(listener);
  }

  /** Called at once when a device that could be reached no longer can, its removal included. */
  onUnreachable(listener: (device: Device) => void): void {
    this.#lossListeners.add(listener);
  }

  /** Called when devices come and go, and when what one can do or its limits change. */
  onChange(listener: () => void): void {
    this.#changeListeners.add(listener);
  }

  /** Called before the description of a device changes, which ends what it was doing. What it returns is called after. */
  onRedescribe(listener: (device: Device) => () => void): void {
    this.#redescribeListeners.add(listener);
  }

  /** Told of each value of each device, as it comes. There is one: the history. It must be quick. */
  onReading(listener: NonNullable<DeviceOptions['onReading']>): void {
    this.#readingListener = listener;
  }

  markReachable(device: Device): void {
    for (const listener of this.#reachableListeners) listener(device);
  }

  /** Makes the stored devices of an entry known again, unavailable for now. */
  loadEntry(entryId: string): void {
    for (const record of this.#storage.devices.listForEntry(entryId)) {
      if (!this.#devices.has(record.id)) this.#add(record, this.#readDescriptor(record));
    }
  }

  unloadEntry(entryId: string): void {
    for (const device of this.listForEntry(entryId)) this.#forget(device);
  }

  /** Puts an integration in charge of a device, which is created the first time. */
  declare(entry: EntryRecord, input: unknown, driver: DeviceDriver): Device {
    const descriptor = this.#checkDescriptor(input, driver, entry.integrationId);
    const record =
      this.#storage.devices.findByKey(entry.integrationId, descriptor.key) ?? this.#create(entry, descriptor);
    if (record.entryId !== entry.id) throw new Error(`The device "${descriptor.key}" belongs to another entry`);

    const device = this.#devices.get(record.id) ?? this.#add(record, this.#readDescriptor(record));
    if (device.isAttached) throw new Error(`The device "${descriptor.key}" is declared twice`);
    device.attach(driver);
    this.describe(device, descriptor);
    device.tellCeilings();
    return device;
  }

  /** Same as `declare`, for a device already declared. */
  redescribe(device: Device, input: unknown, driver: DeviceDriver): void {
    const descriptor = this.#checkDescriptor(input, driver, device.integrationId);
    if (descriptor.key !== device.key) throw new Error('The key of a device cannot change');
    this.describe(device, descriptor);
  }

  setInfo(device: Device, info: DeviceInfo): void {
    const { declared: descriptor } = device;
    this.describe(device, parseDescriptor({ ...descriptor, info: { ...descriptor.info, ...info } }));
  }

  describe(device: Device, descriptor: CompleteDescriptor): void {
    const before = JSON.stringify(device.declared);
    // Before the values it could let through.
    for (const limit of newInitialLimits(device, descriptor)) this.#applyLimit(device, limit);
    if (JSON.stringify(descriptor) === before) {
      device.describe(descriptor);
      return;
    }
    this.#storage.devices.updateDescriptor(device.id, descriptor);
    this.#noteLimitable(device.id, descriptor.capabilities);
    this.#redescribe(device, () => device.describe(descriptor));
  }

  rename(id: string, name: string): Device {
    const device = this.get(id);
    this.#storage.devices.updateName(id, name.trim());
    device.rename(name.trim());
    return device;
  }

  setLimit(id: string, limit: LimitRecord): Device {
    const device = this.get(id);
    const capability = device.findCapability(limit.capability);
    if (!capability) throw new ApiError(404, 'unknown_capability', 'This device has no such capability');
    if (!isNumeric(capability)) throw new ApiError(400, 'not_limitable', 'Only numbers can be limited');

    const { max, maxRise } = limit;
    const lowest = ceilingFloor(capability);
    const highest = capability.limits?.max ?? capability.max;
    if (max !== null && (max < lowest || max > highest)) {
      throw new ApiError(400, 'limit_out_of_range', `The limit goes from ${lowest} to ${highest}`);
    }
    if (maxRise !== null) {
      if (capability.kind !== 'level') throw new ApiError(400, 'not_limitable', 'Only a level can rise slowly');
      const fastest = capability.limits?.maxRise;
      if (fastest !== undefined && maxRise > fastest) {
        throw new ApiError(400, 'limit_out_of_range', `It may not rise faster than ${fastest} per second`);
      }
    }
    this.#applyLimit(device, limit);
    return device;
  }

  /** Replaces what someone chose for a capability whose integration cannot judge. */
  adjust(id: string, adjustment: AdjustmentRecord): Device {
    const device = this.get(id);
    const { capabilities } = device.declared;
    const capability = capabilities.find(({ key }) => key === adjustment.capability);
    if (!capability) throw new ApiError(404, 'unknown_capability', 'This device has no such capability');
    if (!capability.isAdjustable) {
      throw new ApiError(400, 'not_adjustable', 'The integration knows its safe value and its sensitivity');
    }
    let adjusted: Capability;
    try {
      const { safeValue } = adjustment;
      const ceiling = device.maxOf(capability);
      if (isNumeric(capability) && typeof safeValue === 'number' && ceiling !== undefined) {
        requireValue(capability, safeValue);
        if (ceilingFloor({ ...capability, safeValue }) > ceiling) {
          throw new ApiError(400, 'safe_value_above_limit', `The limit is ${ceiling}`);
        }
      }
      adjusted = adjustCapability(capability, adjustment, capabilities);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(400, 'invalid_value', error instanceof Error ? error.message : 'Not possible');
    }
    // As it will be used, on a step of the range. What is declared anyway is no choice.
    const { safeValue, sensitivity } = adjusted;
    const chosen: AdjustmentRecord = {
      capability: capability.key,
      ...(safeValue !== capability.safeValue && { safeValue }),
      ...(sensitivity !== capability.sensitivity && { sensitivity }),
    };
    this.#storage.devices.setAdjustment(id, chosen);
    this.#redescribe(device, () => device.adjust(chosen));
    return device;
  }

  #redescribe(device: Device, change: () => void): void {
    const settle = [...this.#redescribeListeners].map((listener) => listener(device));
    change();
    for (const listener of settle) listener();
    this.#publishChange();
  }

  #publishChange(): void {
    for (const listener of this.#changeListeners) listener();
  }

  /** Chooses whether a general stop leaves a lock as it is, instead of bringing it to its safe value. */
  setKeptAtStop(id: string, key: string, isKept: boolean): Device {
    const device = this.get(id);
    const capability = device.findCapability(key);
    if (!capability) throw new ApiError(404, 'unknown_capability', 'This device has no such capability');
    if (!capability.isStopOptional) {
      throw new ApiError(400, 'stop_not_optional', 'A general stop always brings this to its safe value');
    }
    this.#storage.devices.setKeptAtStop(id, key, isKept);
    device.setKeptAtStop(key, isKept);
    return device;
  }

  /** Where the sounds of this device are heard; null: where the server is by default. */
  setAudioTargets(id: string, targets: string[] | null): Device {
    const device = this.get(id);
    this.#storage.devices.setAudioTargets(id, targets);
    device.setAudioTargets(targets);
    return device;
  }

  /** Outputs that are gone for good, for hidden devices too. Without any left, a device has no choice of its own. */
  dropAudioTargets(gone: ReadonlySet<string>): void {
    for (const { deviceId, targets } of this.#storage.devices.listAudioTargets()) {
      const kept = targets.filter((target) => !gone.has(target));
      if (kept.length === targets.length) continue;
      const next = kept.length > 0 ? kept : null;
      this.#storage.devices.setAudioTargets(deviceId, next);
      this.find(deviceId)?.setAudioTargets(next);
    }
  }

  /** Only for a device its integration no longer declares, or whose entry goes away. */
  remove(device: Device): void {
    this.#storage.devices.delete(device.id);
    this.#forget(device);
  }

  #create(entry: EntryRecord, { key, name, ...rest }: CompleteDescriptor): DeviceRecord {
    const { integrationId } = entry;
    // The same device added again may have its id back; another one never does.
    const id = firstFreeId(toDeviceId(name), (candidate) => {
      const owner = this.#storage.devices.findIdOwner(candidate);
      return !owner || (owner.integrationId === integrationId && owner.key === key);
    });
    const record: DeviceRecord = {
      id,
      entryId: entry.id,
      integrationId,
      key,
      name,
      descriptor: { key, name, ...rest },
      createdAt: Date.now(),
    };
    this.#storage.devices.insert(record);
    // Ceilings given before it was removed apply again.
    this.#noteLimitable(id, rest.capabilities);
    for (const { key: capability, initialLimit } of rest.capabilities) {
      const { max = null, maxRise = null } = initialLimit ?? {};
      if (initialLimit) this.#storage.devices.setLimit(id, { capability, max, maxRise });
    }
    return record;
  }

  #noteLimitable(id: string, capabilities: readonly Capability[]): void {
    this.#storage.devices.noteLimitable(id, capabilities.filter(isNumeric).map(({ key }) => key));
  }

  #applyLimit(device: Device, limit: LimitRecord): void {
    this.#storage.devices.setLimit(device.id, limit);
    device.setLimit(limit);
    this.#publishChange();
  }

  #add(record: DeviceRecord, descriptor: CompleteDescriptor): Device {
    const topic = this.#state.define({
      name: deviceTopic(record.id),
      permission: 'devices.view',
      retain: true,
      start: () => {
        device.startWatching();
        return () => device.endWatching();
      },
    });
    const device = new Device({
      record,
      descriptor,
      topic,
      limits: this.#storage.devices.listLimits(record.id),
      adjustments: this.#storage.devices.listAdjustments(record.id),
      keptAtStop: this.#storage.devices.listKeptAtStop(record.id),
      audioTargets: this.#storage.devices.listAudioTargets().find(({ deviceId }) => deviceId === record.id)?.targets ?? null,
      timeouts: this.#timeouts,
      onSummaryChange: (changed) => this.#publishSummary(changed),
      onError: (error, message) => this.#log.warn({ err: error, device: record.id }, message),
      onReading: (...reading) => {
        try {
          this.#readingListener?.(...reading);
        } catch (error) {
          // A device must work whatever becomes of what is recorded of it.
          this.#log.error({ err: error, device: record.id }, 'reading listener failed');
        }
      },
    });
    this.#devices.set(device.id, device);
    this.#publishSummary(device);
    this.#publishChange();
    return device;
  }

  #forget(device: Device): void {
    device.detach();
    this.#devices.delete(device.id);
    this.#state.remove(deviceTopic(device.id));
    for (const key of ['name', 'available', 'active']) this.#summary.delete(`${device.id}.${key}`);
    this.#publishChange();
  }

  #publishSummary(device: Device): void {
    this.#summary.update({
      [`${device.id}.name`]: device.name,
      [`${device.id}.available`]: device.available,
      [`${device.id}.active`]: device.isActive,
    });
    if (device.available) this.#reached.add(device);
    else if (this.#reached.delete(device)) for (const listener of this.#lossListeners) listener(device);
  }

  #checkDescriptor(input: unknown, driver: DeviceDriver, integrationId: string): CompleteDescriptor {
    const descriptor = parseDescriptor(input);
    this.#cards.requireDeclared(integrationId, descriptor);
    const unstoppable = driver.stop ? undefined : needsDriverStop(descriptor);
    if (unstoppable) {
      throw new Error(
        `Capability "${unstoppable.key}": with the sensitivity ${unstoppable.sensitivity} and no safeValue, ` +
          'the driver must provide stop()',
      );
    }
    const adjustable = driver.stop ? undefined : descriptor.capabilities.find(({ isAdjustable }) => isAdjustable);
    if (adjustable) throw new Error(`Capability "${adjustable.key}" is adjustable: the driver must provide stop()`);
    const unplayable = driver.play ? undefined : needsDriverPlay(descriptor);
    if (unplayable) throw new Error(`Capability "${unplayable.key}" declares a pattern: the driver must provide play()`);
    return descriptor;
  }

  /** What was stored may date from a version that described devices differently. */
  #readDescriptor(record: DeviceRecord): CompleteDescriptor {
    try {
      return parseDescriptor(record.descriptor);
    } catch (error) {
      this.#log.warn({ err: error, device: record.id }, 'stored description ignored');
      return parseDescriptor({ key: record.key, name: record.name });
    }
  }
}

/**
 * The limits to start from that a new description brings: for a capability the device did not have, or that
 * had no such limit so far. What the user chose stays.
 */
function newInitialLimits(device: Device, { capabilities }: CompleteDescriptor): LimitRecord[] {
  return capabilities.flatMap(({ key: capability, initialLimit }) => {
    if (!initialLimit || device.findCapability(capability)?.initialLimit) return [];
    const chosen = device.userLimits.find((limit) => limit.capability === capability);
    const max = chosen?.max ?? initialLimit.max ?? null;
    const maxRise = chosen?.maxRise ?? initialLimit.maxRise ?? null;
    return [{ capability, max, maxRise }];
  });
}
