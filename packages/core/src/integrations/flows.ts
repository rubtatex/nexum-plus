import { randomUUID } from 'node:crypto';
import { TransportError, type ConfigFlow, type FlowResult, type FormResult, type JsonObject } from '@nexumplus/sdk';
import type { FastifyBaseLogger } from 'fastify';
import { Value } from 'typebox/value';
import { ApiError } from '../api/errors.ts';
import { FlowResultSchema } from '../api/integration-schemas.ts';
import { toItemId, type Discovery } from '../discovery/discovery.ts';
import type { TransportHub, TransportScope } from '../transports/transport-hub.ts';
import { checkForm } from './form.ts';
import type { EntryView, IntegrationManager } from './manager.ts';

const MAX_FLOWS = 20;
/** Without an answer from the user. */
const LIFETIME_MS = 15 * 60_000;
/** Pairing may ask someone to press a button. */
const STEP_TIMEOUT_MS = 60_000;

export type FlowView = { id: string; integration: string } & (
  | (Omit<FormResult, 'errors'> & Required<Pick<FormResult, 'errors'>>)
  | { type: 'created'; entry: EntryView }
  | { type: 'aborted'; reason: string; message: string }
);

interface Flow {
  readonly id: string;
  readonly integrationId: string;
  readonly itemId: string | undefined;
  readonly controller: AbortController;
  readonly transports: TransportScope;
  steps: ConfigFlow | undefined;
  form: FormResult | undefined;
  isBusy: boolean;
  expiry: NodeJS.Timeout | undefined;
}

export interface FlowsOptions {
  integrations: IntegrationManager;
  discovery: Discovery;
  transports: TransportHub;
  log: FastifyBaseLogger;
  lifetimeMs?: number | undefined;
  stepTimeoutMs?: number | undefined;
}

/** Config flows under way. They only live in memory: nothing exists until the last step. */
export class Flows {
  readonly #options: FlowsOptions;
  readonly #flows = new Map<string, Flow>();

  constructor(options: FlowsOptions) {
    this.#options = options;
    // They hold a step of code that is no longer there, and maybe a port its successor will want.
    options.integrations.onCodeChange((id) => {
      for (const flow of [...this.#flows.values()]) if (flow.integrationId === id) this.#end(flow);
    });
    options.integrations.onChange(() => {
      for (const flow of [...this.#flows.values()]) {
        if (!options.integrations.get(flow.integrationId).enabled) this.#end(flow);
      }
    });
  }

  async start(integrationId: string, itemId: string | undefined): Promise<FlowView> {
    const { integrations, discovery, transports, log } = this.#options;
    if (this.#flows.size >= MAX_FLOWS) {
      throw new ApiError(429, 'too_many_flows', 'Finish or cancel the other configurations first');
    }
    const discovered = itemId === undefined ? undefined : discovery.get(itemId);
    const { manifest } = integrations.get(integrationId);
    const controller = new AbortController();
    const flow: Flow = {
      id: randomUUID(),
      integrationId,
      itemId,
      controller,
      transports: transports.createScope(manifest.name, manifest, controller.signal),
      steps: undefined,
      form: undefined,
      isBusy: false,
      expiry: undefined,
    };
    this.#flows.set(flow.id, flow);
    try {
      const code = await integrations.codeOf(integrationId);
      const { signal } = flow.controller;
      return await this.#advance(flow, () => {
        flow.steps = code.createFlow({
          discovered,
          entries: integrations
            .listEntries()
            .filter(({ record }) => record.integrationId === integrationId)
            .map(({ record }) => ({ title: record.title, uniqueId: record.uniqueId ?? undefined })),
          log: log.child({ integration: integrationId }),
          signal,
          get serial() {
            return flow.transports.serial;
          },
          get bluetooth() {
            return flow.transports.bluetooth;
          },
          discover: (durationMs) => discovery.scanFor(integrationId, durationMs, signal),
        });
        return flow.steps.start();
      });
    } catch (error) {
      this.#end(flow);
      throw error;
    }
  }

  get(id: string): FlowView {
    const flow = this.#require(id);
    if (!flow.form) throw busy();
    return this.#viewForm(flow, flow.form);
  }

  async submit(id: string, step: string, input: Record<string, unknown>): Promise<FlowView> {
    const flow = this.#require(id);
    const { form, steps } = flow;
    if (flow.isBusy || !form || !steps) throw busy();
    if (step !== form.step) throw new ApiError(409, 'wrong_step', `The current step is "${form.step}"`);
    const checked = checkForm(form.fields, input);
    if ('errors' in checked) {
      this.#keepAlive(flow);
      flow.form = { ...form, errors: checked.errors };
      return this.#viewForm(flow, flow.form);
    }
    return this.#advance(flow, () => steps.submit(step, checked.values));
  }

  cancel(id: string): void {
    this.#end(this.#require(id));
  }

  close(): void {
    for (const flow of [...this.#flows.values()]) this.#end(flow);
  }

  /** Runs one step of the integration and acts on its result. */
  async #advance(flow: Flow, run: () => FlowResult | Promise<FlowResult>): Promise<FlowView> {
    flow.isBusy = true;
    clearTimeout(flow.expiry);
    try {
      const result = await this.#runStep(flow, run);
      // What was opened to try the device is about to be opened for good.
      if (result.type === 'create') await flow.transports.release();
      switch (result.type) {
        case 'form':
          flow.form = result;
          return this.#viewForm(flow, result);
        case 'abort':
          this.#end(flow);
          return { ...identify(flow), type: 'aborted', reason: result.reason, message: result.message };
        case 'create': {
          const entry = await this.#create(flow, result);
          this.#end(flow);
          return { ...identify(flow), type: 'created', entry };
        }
      }
    } catch (error) {
      if (error instanceof ApiError && error.code === 'already_configured') {
        this.#end(flow);
        return { ...identify(flow), type: 'aborted', reason: error.code, message: error.message };
      }
      throw error;
    } finally {
      flow.isBusy = false;
      this.#keepAlive(flow);
    }
  }

  async #runStep(flow: Flow, run: () => FlowResult | Promise<FlowResult>): Promise<FlowResult> {
    const { log, stepTimeoutMs = STEP_TIMEOUT_MS } = this.#options;
    const { signal } = flow.controller;
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const interrupted = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('The step took too long')), stepTimeoutMs);
        onAbort = () => reject(unknownFlow());
        signal.addEventListener('abort', onAbort);
      });
      const result: unknown = await Promise.race([(async () => run())(), interrupted]);
      return parseResult(result);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error instanceof TransportError) {
        log.info({ err: error, integration: flow.integrationId }, 'config flow could not reach the device');
        return explainTransportError(flow, error);
      }
      log.warn({ err: error, integration: flow.integrationId }, 'config flow step failed');
      // The flow stays where it was, so that the user can try again.
      throw new ApiError(502, 'flow_failed', 'The integration could not complete this step');
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  async #create(flow: Flow, result: FlowResult & { type: 'create' }): Promise<EntryView> {
    const discovered = new Set((result.discovered ?? []).map(toItemId));
    if (flow.itemId !== undefined) discovered.add(flow.itemId);
    try {
      return await this.#options.integrations.addEntry(flow.integrationId, {
        title: result.title,
        data: result.data,
        uniqueId: result.uniqueId ?? null,
        discovered: [...discovered],
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      this.#options.log.error({ err: error, integration: flow.integrationId }, 'entry not created');
      throw new ApiError(502, 'flow_failed', 'The integration refused its own configuration');
    }
  }

  #viewForm(flow: Flow, form: FormResult): FlowView {
    return { ...identify(flow), ...form, errors: form.errors ?? [] };
  }

  #keepAlive(flow: Flow): void {
    clearTimeout(flow.expiry);
    if (!this.#flows.has(flow.id)) return;
    flow.expiry = setTimeout(() => this.#end(flow), this.#options.lifetimeMs ?? LIFETIME_MS).unref();
  }

  #end(flow: Flow): void {
    clearTimeout(flow.expiry);
    if (!this.#flows.delete(flow.id)) return;
    flow.controller.abort();
    void flow.transports.release();
  }

  #require(id: string): Flow {
    const flow = this.#flows.get(id);
    if (!flow) throw unknownFlow();
    return flow;
  }
}

function identify({ id, integrationId }: Flow): { id: string; integration: string } {
  return { id, integration: integrationId };
}

/** An integration need not catch them: the user stays on the step, or learns why there is none. */
function explainTransportError({ form }: Flow, { code, message }: TransportError): FlowResult {
  return form ? { ...form, errors: [{ code, message }] } : { type: 'abort', reason: code, message };
}

function unknownFlow(): ApiError {
  return new ApiError(404, 'unknown_flow', 'This configuration is finished, cancelled or has expired');
}

function busy(): ApiError {
  return new ApiError(409, 'flow_busy', 'The previous step is still running');
}

/** Checks what the integration returned, and drops what JSON cannot hold. */
function parseResult(result: unknown): FlowResult {
  const copy: unknown = JSON.parse(JSON.stringify(result ?? null));
  if (!Value.Check(FlowResultSchema, copy)) throw new Error('A step returned something that is not a flow result');
  if (copy.type === 'form') {
    for (const field of copy.fields) if (field.type === 'text' && field.pattern) new RegExp(field.pattern, 'u');
  }
  return copy.type === 'create' ? { ...copy, data: copy.data as JsonObject } : copy;
}
