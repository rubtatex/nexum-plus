import { deviceTopic, type DeviceRegistry } from '../devices/registry.ts';
import type { StateStore } from '../state/state-store.ts';
import type { Scalar, TopicState } from '../state/topic-state.ts';

/** The values of devices, as clients see them: attributes that must be polled are only read while watched. */
export class LiveValues {
  readonly #state: StateStore;
  readonly #watches = new Set<Watch>();

  constructor(state: StateStore, devices: DeviceRegistry) {
    this.#state = state;
    devices.onChange(() => {
      for (const watch of [...this.#watches]) watch.follow();
    });
  }

  readonly read = (device: string, key: string): Scalar => this.#state.read(deviceTopic(device))?.[key] ?? null;

  /**
   * Follows devices, those that are not there yet included. `listener` gets what changed of one, or its whole
   * state when it comes, with `isNew`. Returns how to stop.
   */
  watch(devices: Iterable<string>, listener: Listener): () => void {
    const watch = new Watch(this.#state, new Set(devices), listener);
    this.#watches.add(watch);
    watch.follow();
    return () => {
      this.#watches.delete(watch);
      watch.end();
    };
  }
}

type Listener = (device: string, changes: TopicState, isNew: boolean) => void;

class Watch {
  readonly #state: StateStore;
  readonly #devices: ReadonlySet<string>;
  readonly #listener: Listener;
  readonly #followed = new Map<string, () => void>();

  constructor(state: StateStore, devices: ReadonlySet<string>, listener: Listener) {
    this.#state = state;
    this.#devices = devices;
    this.#listener = listener;
  }

  follow(): void {
    for (const device of this.#devices) {
      const topic = deviceTopic(device);
      if (this.#followed.has(device) || !this.#state.read(topic)) continue;
      const { state, unsubscribe } = this.#state.subscribe(
        topic,
        ({ changes }) => this.#listener(device, changes, false),
        () => {
          this.#followed.delete(device);
          this.#listener(device, {}, true);
        },
      );
      this.#followed.set(device, unsubscribe);
      this.#listener(device, state, true);
    }
  }

  end(): void {
    for (const unsubscribe of this.#followed.values()) unsubscribe();
    this.#followed.clear();
  }
}
