import {
  findPort,
  toPortOptions,
  toPortReference,
  TransportError,
  type ConfigFlow,
  type FlowContext,
  type FlowResult,
  type FormError,
  type FormValues,
  type SerialPortReference,
} from '@nexumplus/sdk';
import { toData } from './entry.ts';
import { Et312Link, NotAnEt312 } from './link.ts';
import { SETTINGS } from './protocol.ts';

export class Et312Flow implements ConfigFlow {
  readonly #context: FlowContext;

  constructor(context: FlowContext) {
    this.#context = context;
  }

  start(): Promise<FlowResult> {
    return this.#askPort();
  }

  async submit(_step: string, values: FormValues): Promise<FlowResult> {
    const info = findPort(await this.#context.serial.list(), String(values.port));
    if (!info) return this.#askPort();
    const port = toPortReference(info);
    const error = await this.#identify(port);
    // Once the port is closed: it would not be offered again otherwise.
    if (error) return this.#askPort(error);
    return { type: 'create', title: 'ET-312', data: toData({ port, key: 0 }) };
  }

  /** Reads the model and nothing more: no key is asked for, and nothing is written in the memory. */
  async #identify(port: SerialPortReference): Promise<FormError | undefined> {
    const connection = await this.#context.serial.open(port, SETTINGS);
    try {
      await new Et312Link(connection).open([0]);
      return undefined;
    } catch (error) {
      if (error instanceof NotAnEt312) return { field: 'port', code: 'not_et312', message: 'This is not an ET-312' };
      if (!(error instanceof TransportError) || error.code !== 'timeout') throw error;
      const message = 'No ET-312 answers. Turn it off and on, then try again.';
      return { field: 'port', code: 'no_answer', message };
    } finally {
      await connection.close();
    }
  }

  async #askPort(...errors: FormError[]): Promise<FlowResult> {
    const options = toPortOptions(await this.#context.serial.list());
    if (options.length === 0) return { type: 'abort', reason: 'no_port', message: 'No free serial port' };
    return {
      type: 'form',
      step: 'port',
      title: 'Where is the ET-312 plugged in?',
      fields: [{ key: 'port', label: 'Port', type: 'choice', options }],
      errors,
    };
  }
}
