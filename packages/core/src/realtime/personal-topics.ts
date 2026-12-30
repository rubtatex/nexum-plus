import type { Auth } from '../access/accounts.ts';
import type { Permission } from '../access/permissions.ts';
import { toDeviceAccess } from '../api/serialize.ts';
import type { Automations } from '../automations/automations.ts';
import type { Dashboards } from '../dashboards/dashboards.ts';
import type { DeviceRegistry } from '../devices/registry.ts';
import { StateStore, type TopicWriter } from '../state/state-store.ts';
import type { TopicState } from '../state/topic-state.ts';

/** A topic whose values depend on who subscribes. */
export interface PersonalTopicDefinition {
  name: string;
  permission: Permission;
  read: (auth: Auth) => TopicState;
}

/** What the caller may do with each device. */
export const accessTopic = (devices: DeviceRegistry): PersonalTopicDefinition => ({
  name: 'access',
  permission: 'devices.view',
  read: (auth) => {
    const state: TopicState = {};
    for (const device of devices.list()) {
      const { configure, capabilities } = toDeviceAccess(device, auth);
      state[`${device.id}.configure`] = configure;
      for (const { capability, refusal, max, maxFrom } of capabilities) {
        state[`${device.id}.${capability}.refusal`] = refusal;
        state[`${device.id}.${capability}.max`] = max;
        state[`${device.id}.${capability}.maxFrom`] = maxFrom;
      }
    }
    return state;
  },
});

/** The dashboards the caller sees. */
export const dashboardsTopic = (dashboards: Dashboards): PersonalTopicDefinition => ({
  name: 'dashboards',
  permission: 'devices.view',
  read: (auth) => dashboards.toTopic(auth),
});

/** The automations, and whether the caller may start each. */
export const automationsTopic = (automations: Automations): PersonalTopicDefinition => ({
  name: 'automations',
  permission: 'devices.view',
  read: (auth) => automations.toTopic(auth),
});

/** One of them, for one connection. */
export class PersonalTopic {
  readonly store: StateStore;
  readonly #definition: PersonalTopicDefinition;
  readonly #writer: TopicWriter;

  constructor(definition: PersonalTopicDefinition, auth: Auth, onError: (error: unknown) => void) {
    const { name, permission } = definition;
    this.#definition = definition;
    this.store = new StateStore({ onError });
    this.#writer = this.store.define({ name, permission });
    this.update(auth);
  }

  update(auth: Auth): void {
    const { name, read } = this.#definition;
    const state = read(auth);
    for (const key of Object.keys(this.store.read(name) ?? {})) if (!(key in state)) this.#writer.delete(key);
    this.#writer.update(state);
  }
}
