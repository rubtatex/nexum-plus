import type { Capability, CommandResult, Scalar } from '@nexumplus/core/api-types';
import type { CardCommand, CardCommandError, CardCommandResult } from '@nexumplus/sdk/card';
import { effectScope, onScopeDispose, watch } from 'vue';
import { ApiError } from '../api/client.ts';
import { needsConfirmation } from '../devices/capabilities.ts';
import { useDrive } from '../devices/drive.ts';

export interface CardCommandOptions {
  capability: (key: string) => Capability | undefined;
  /** The code that says why nothing can be sent now, or undefined. */
  blocked: (capability: string) => string | undefined;
  value: (capability: string) => Scalar;
  maxRise: (capability: string) => number | null;
  send: (capability: string, value: Scalar, durationMs: number | undefined) => Promise<CommandResult>;
  /** Asks the user. Resolves to false when they do not want it, or when it can no longer be done. */
  confirm: (capability: Capability, value: Scalar) => Promise<boolean>;
  errorText: (error: ApiError) => string;
}

interface Waiting {
  value: Scalar;
  resolve: (result: CardCommandResult) => void;
  reject: (error: ApiError) => void;
}

const cancelled = () => new ApiError(0, 'cancelled', 'Cancelled');

/** `send` of a custom card: the way of any control of the interface, seen as promises. Call in a scope. */
export function useCardCommands(options: CardCommandOptions): (command: CardCommand) => Promise<CardCommandResult> {
  const scope = effectScope();
  const drivers = new Map<string, ReturnType<typeof createDriver>>();
  let isAsking = false;

  function createDriver(key: string) {
    /** Not handed over yet. The pacer keeps one value at most, and so does this. */
    let waiting: Waiting | undefined;
    const drop = (error: ApiError) => {
      const dropped = waiting;
      waiting = undefined;
      dropped?.reject(error);
    };
    const { target, drive, cancel } = useDrive({
      value: () => options.value(key),
      maxRise: () => options.maxRise(key),
      send: async (value, durationMs) => {
        const current = waiting;
        waiting = undefined;
        try {
          const result = await options.send(key, value, durationMs);
          current?.resolve(result);
          return result;
        } catch (error) {
          if (error instanceof ApiError) current?.reject(error);
          throw error;
        }
      },
      // The value that waited for its turn is dropped with the one that failed.
      onError: (error) => error && drop(error),
    });
    const stop = () => {
      cancel();
      drop(cancelled());
    };
    watch(() => options.blocked(key), (code) => code !== undefined && stop());
    onScopeDispose(stop);

    return {
      target,
      drive: (value: Scalar, durationMs: number | undefined) =>
        new Promise<CardCommandResult>((resolve, reject) => {
          waiting?.resolve(superseded(waiting.value));
          waiting = { value, resolve, reject };
          drive(value, durationMs);
        }),
    };
  }

  function driverOf(key: string) {
    let driver = drivers.get(key);
    if (!driver) drivers.set(key, (driver = scope.run(() => createDriver(key))!));
    return driver;
  }

  async function execute({ capability: key, value = null, durationMs }: CardCommand): Promise<CardCommandResult> {
    const capability = options.capability(key);
    if (!capability) throw new ApiError(0, 'unknown_capability', `No capability "${key}"`);
    const refuse = () => {
      // An element may go on after its card was closed.
      if (!scope.active) throw cancelled();
      const code = options.blocked(key);
      if (code !== undefined) throw new ApiError(0, code, 'Refused by the interface');
    };
    refuse();
    const driver = driverOf(key);
    // The card is a program: only an answer tells that a person is behind.
    if (capability.isPersonOnly || needsConfirmation(capability, driver.target.value ?? options.value(key), value)) {
      // One question at a time: what is confirmed must be what was read.
      if (isAsking) throw cancelled();
      isAsking = true;
      try {
        if (!(await options.confirm(capability, value))) throw cancelled();
      } finally {
        isAsking = false;
      }
      refuse();
    }
    return driver.drive(value, durationMs);
  }

  return async (command) => {
    try {
      return await execute(command);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      throw toCardError(error, options.errorText);
    }
  };
}

function superseded(value: Scalar): CardCommandResult {
  return { requested: value, applied: value, limited: false, limitedBy: null, durationMs: null, delivery: 'superseded' };
}

function toCardError(error: ApiError, errorText: (error: ApiError) => string): CardCommandError {
  // The contract has its own word for a server that does not answer.
  const code = error.code === 'unreachable' ? 'disconnected' : error.code;
  return Object.assign(new Error(code === 'cancelled' ? '' : errorText(error)), { code });
}
