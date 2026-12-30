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
import { announce, NotAComponent } from './component.ts';
import { describeComponent, toName, type Announcement } from './description.ts';
import { toData } from './entry.ts';
import { SETTINGS } from './protocol.ts';

export class ComponentFlow implements ConfigFlow {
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
    const result = await this.#identify(port);
    // Once the port is closed: it would not be offered again otherwise.
    if ('code' in result) return this.#askPort(result);
    const title = toName(describeComponent(result).introduction);
    return { type: 'create', title, data: toData({ port, announcement: result }) };
  }

  async #identify(port: SerialPortReference): Promise<Announcement | FormError> {
    const connection = await this.#context.serial.open(port, SETTINGS);
    try {
      const { announcement } = await announce(connection, port);
      try {
        describeComponent(announcement);
      } catch (error) {
        throw new NotAComponent('Not understood', { cause: error });
      }
      return announcement;
    } catch (error) {
      if (error instanceof NotAComponent) {
        return { field: 'port', code: 'not_a_component', message: 'This is not a SlvCtrl+ component' };
      }
      if (!(error instanceof TransportError) || error.code !== 'timeout') throw error;
      return { field: 'port', code: 'no_answer', message: 'No component answers on this port' };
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
      title: 'Where is the component plugged in?',
      fields: [{ key: 'port', label: 'Port', type: 'choice', options }],
      errors,
    };
  }
}
